# @tandem/server

The collaboration and media server for Tandem. One Node process, one data directory, no database and
no native dependencies:

- **Realtime** — Yjs sync and presence over WebSocket (`/ws/:projectId/:doc`, `doc` = `project` or `review`),
  wire-compatible with y-websocket framing. An editor that does not read the project as it is written
  is kept from it (see "Editors of different builds").
- **API** — projects, invite links, versions and resumable media uploads under `/api`.
- **Static hosting** — serves the built site at `/` and the built editor at `/app/` when those builds exist.
- **The share command** — the same server on somebody's own computer, with a web address for as long as its
  window is open (see "Sharing from a computer").

The wire contract lives in [`packages/core/src/protocol.ts`](../../packages/core/src/protocol.ts).

## Running

```sh
pnpm --filter @tandem/server dev      # tsx watch, restarts on change
pnpm --filter @tandem/server build    # bundles to dist/server.js and dist/share.js (build.mjs)
pnpm --filter @tandem/server start    # node dist/server.js
pnpm vitest run apps/server           # tests (from the repo root)
```

`dist/server.js` is self-contained; copy it anywhere and run it with Node ≥ 20.
On `SIGINT`, `SIGTERM` and `SIGHUP` (the terminal was closed) the server disconnects clients, writes every
open document to disk and exits. Another signal, a second or more after the first, ends it at once. The
exit code is `0` when everything was written and `1` when something could not be.

It can also be embedded (this is what the tests do):

```ts
import { createTandemServer } from './src/server';
const server = await createTandemServer({ dataDir: './data', port: 0 });
console.log(server.url);
await server.close();
```

## Configuration

| Variable                    | Default                | Meaning                                                                                                      |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `PORT`                      | `8787`                 | TCP port.                                                                                                    |
| `HOST`                      | `0.0.0.0`              | Address to listen on, or several with commas between them, such as `127.0.0.1,::1`.                          |
| `PUBLIC_URL`                | none                   | The origin others reach this server at, such as `https://tandem.example.com` (see "Identity").               |
| `TANDEM_CREATE_KEY`         | none                   | Key that `POST /api/projects` needs from then on (see "Who may make projects").                              |
| `EDITOR_URL`                | none                   | Editor hosted elsewhere: while none is served here, `/app/` leads there, and `/` if there is no site.        |
| `DATA_DIR`                  | `./data`               | Where everything is stored (see below).                                                                      |
| `CORS_ORIGIN`               | `*`                    | `Access-Control-Allow-Origin` of the API. The editor's origin in production; `none`: no CORS headers.        |
| `EDITOR_DIST`               | `../editor/dist`       | Built editor, served at `/app/`. The default counts from this package; `none` serves none.                   |
| `SITE_DIST`                 | `../site/dist`         | Built site, served at `/`. `none` serves none.                                                               |
| `MAX_UPLOAD_BYTES`          | `21474836480` (20 GiB) | Largest single asset.                                                                                        |
| `KEEP_FREE_BYTES`           | 2 GiB, or 5 % if less  | What uploads and named versions leave of the disk. `0` lets them fill it.                                    |
| `UPLOAD_EXPIRY_DAYS`        | `7`                    | Days after which the stored part of an upload that was never finished is deleted; `0` keeps them.            |
| `UNUSED_MEDIA_EXPIRY_HOURS` | `24`                   | Hours after which media that neither a project nor one of its versions refers to is deleted; `0` keeps it.   |
| `TANDEM_OPEN_CREATE`        | `true`                 | Whether anyone may `POST /api/projects`. With `false` the endpoint answers 403.                              |
| `MAX_CREATES_PER_HOUR`      | `30`                   | Projects one client address may create per hour. More are refused with `429`.                                |
| `AUTO_SNAPSHOT_MS`          | `600000` (10 min)      | Interval of automatic versions while a project changes; `0` turns them off.                                  |
| `TRUST_PROXY`               | `false`                | Tell clients apart by the last `X-Forwarded-For` entry. Enable only behind a reverse proxy that sets it.     |
| `MAX_CONNECTIONS_PER_IP`    | `200`                  | WebSockets one client address may hold open at a time (an editor tab uses two). More are refused with `429`. |
| `MAX_CONNECTIONS_PER_ROOM`  | `100`                  | WebSockets per room, i.e. per document of a project. More are refused with `503` (see the security model).   |
| `MAX_PROJECT_DOC_BYTES`     | `33554432` (32 MiB)    | Size a project document may reach. At the limit it takes no more changes (see "Limits").                     |
| `MAX_REVIEW_DOC_BYTES`      | `2097152` (2 MiB)      | The same for a review document (the comments of a project).                                                  |
| `MAX_OPEN_DOC_BYTES`        | 1 % of the V8 heap     | Size of all documents held in memory at the same time. No document's limit is more than half of it.          |
| `MAX_PRESENCE_BYTES`        | `262144` (256 KiB)     | Largest presence update (cursor, selection) that is relayed, and what one link may show in a room in all.    |
| `MAX_SYNC_BACKLOG_BYTES`    | `134217728` (128 MiB)  | Document copies queued for clients that have not read them yet. Further copies wait for their turn.          |
| `MAX_INCOMING_BYTES`        | `134217728` (128 MiB)  | What may be held of messages that have not arrived completely, across all connections (see "Limits").        |

The server speaks plain HTTP, and **the editor only works over HTTPS** unless it is opened on
`localhost`: browsers switch off WebCodecs, the private file system, service workers, the clipboard
and the microphone on every other page that came over plain HTTP. At `http://your-server:8787/app/`
the editor loads and then decodes nothing, stores nothing on the device and does not open offline.
So put the server behind a reverse proxy that terminates TLS. The proxy must pass WebSocket upgrades
and should not buffer request bodies of uploads. Have it compress as well: this server sends every
file as it is on disk, the editor's code included. With [Caddy](https://caddyserver.com) that is:

```
tandem.example.com {
	encode zstd gzip
	reverse_proxy localhost:8787
}
```

Naming the site is what makes Caddy get and renew a certificate for it, and `reverse_proxy` passes
WebSocket upgrades on and does not buffer uploads. Compression is the `encode` line and nothing
else: without it the editor's code reaches every visitor uncompressed. With it Caddy compresses
pages, scripts and stylesheets and leaves media as it is.

Behind a proxy every request arrives from the proxy's address. Unless `TRUST_PROXY` is on, all clients
then share one rate limit and `MAX_CONNECTIONS_PER_IP` caps the whole server, so turn `TRUST_PROXY` on
(or raise the cap). The two connection limits are a backstop against a client that opens sockets until
the process runs out of memory, not a quota: the defaults leave room for an office behind one address.

## The editor on another origin

The editor is a static build and does not have to be served by this process: a CDN or any static
host will do. These settings connect the pieces.

| Set it for              | Variable          | Meaning                                                                                                                                                               |
| ----------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the editor's build      | `VITE_SERVER_URL` | Address of this server, such as `https://api.example.com`. Without it the editor talks to the origin it was loaded from. `none` is another kind of editor, see below. |
| the editor's build      | `TANDEM_BASE`     | Path the editor is served under. `/app/` by default; `/` for a host of its own.                                                                                       |
| this server             | `CORS_ORIGIN`     | The editor's origin, such as `https://edit.example.com`.                                                                                                              |
| the website's build     | `VITE_EDITOR_URL` | Where the website's links to the editor point. `/app/` by default.                                                                                                    |
| the editor's dev server | `TANDEM_SERVER`   | The server it passes `/api` and `/ws` on to. `http://localhost:8787` by default; this one is for development, not for deployment.                                     |

```sh
VITE_SERVER_URL=https://api.example.com TANDEM_BASE=/ pnpm --filter @tandem/editor build
VITE_EDITOR_URL=https://edit.example.com/ pnpm --filter @tandem/site build
CORS_ORIGIN=https://edit.example.com pnpm --filter @tandem/server start
```

What this server does for the pages it serves, the other host has to do for the editor:

- **HTTPS**, for the reason given above. This server must then be reached over HTTPS as well, or the
  browser blocks the editor's requests and sockets to it as mixed content.
- **Security headers.** The Content-Security-Policy and Permissions-Policy described under "Security
  model" are set on the pages this server sends, and on nothing else. Send them from the other host
  too (`documentSecurityHeaders` in [`src/static.ts`](src/static.ts) has the list), with this
  server's address added to `connect-src`, as `https://` and as `wss://`: the editor fetches
  everything it gets from the server, media included. Keep `microphone=(self)`,
  `camera=(self)` and `display-capture=(self)` in the Permissions-Policy, or recording is refused.
- **Caching.** `index.html` and `sw.js` must be revalidated on every load (`Cache-Control: no-cache`),
  or a deploy does not reach returning visitors. Everything under `assets/` has a hash of its
  content in its name and can be cached for good.
- **The service worker's reach** is the path the editor is served under. Nothing else should live
  under that path.

An editor built with `VITE_SERVER_URL=none` belongs to no server. It works on the device it runs on, and
with whichever server a link names. `pnpm build:hosted` makes such a build for GitHub Pages, and the share
command uses it. It asks a server who it is before it tells it a link or a key (see "Identity"), so a server
it is to work with needs a `PUBLIC_URL`. That address also goes into the links people send each other.
`CORS_ORIGIN` has to let the editor's origin in, which the default does. The editor's side of it is in
[`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

## Sharing from a computer

The share command starts this server on somebody's own computer, gets it a web address and opens the editor
with the key to it. It ends with its window, and the projects stay on that computer. The code is in
[`src/share`](src/share); there are two builds of it:

|              | In a clone: `pnpm share`                                                   | From the free site: `share.mjs`                                        |
| ------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Start**    | builds everything, then runs `dist/share.js`                               | `share.sh` and `share.ps1` fetch it and run it, with a Node if need be |
| **Editor**   | the clone's own, served at `/app/`; friends open it at the public address  | the hosted one of that site; the server serves none                    |
| **Port**     | `PORT`, or `8787`                                                          | `8788`                                                                 |
| **Projects** | `DATA_DIR`, or the `data` folder of this package: the ones of `pnpm start` | `~/.tandem/data`                                                       |
| **Settings** | the limits and intervals of "Configuration" count here as well             | none of them is read                                                   |

The command itself decides about the key, the address and who gets in. `HOST`, `PUBLIC_URL`,
`TANDEM_CREATE_KEY`, `TANDEM_OPEN_CREATE`, `EDITOR_URL`, `EDITOR_DIST`, `SITE_DIST`, `CORS_ORIGIN` and
`TRUST_PROXY` have no effect on it.

| Option                | Meaning                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--port <number>`     | The port on this computer. It is part of the address the editor knows this server by, so keep to one.          |
| `--data <folder>`     | Where the projects are kept.                                                                                   |
| `--editor <address>`  | Address of a hosted editor to use. In a clone, `own` is the clone's.                                           |
| `--tunnel cloudflare` | The default: a quick tunnel of Cloudflare. No account, and another address after each start.                   |
| `--tunnel tailscale`  | Tailscale Funnel. The address stays the same; whoever shares needs an account there and the program installed. |
| `--tunnel none`       | No way in from outside. Links work on this computer only.                                                      |
| `--url <address>`     | An https address of one's own that leads to this port. Starts no tunnel.                                       |
| `--behind-proxy`      | With `--url`: the proxy adds each visitor's address to `X-Forwarded-For` (`TRUST_PROXY`).                      |
| `--new-key`           | Makes a new create key. Connect links from before stop working.                                                |
| `--no-open`           | Does not open the browser, only shows the link.                                                                |
| `--yes`, `-y`         | Downloads what is needed without asking.                                                                       |
| `--version`, `--help` | Also `-v` and `-h`.                                                                                            |

`pnpm share --port 9000` hands an option on, and so does `pnpm share -- --port 9000`.

**A start.** The command makes sure that nobody else is using the data directory or the port, and starts the
server on `127.0.0.1` and `::1`, so that nobody gets in over the local network. New projects need the create
key in `<data>/create-key`. Then it starts the tunnel and asks at the address it was given whether this very
server answers there (`POST /api/identity`), so that an error page or somebody else's computer is never
announced. When it does, the browser opens the **connect link**, which gives the editor the key. The form of
that link is described in [`protocol.ts`](../../packages/core/src/protocol.ts). The browser is started with
`http://localhost:<port>/open/<random>`, which leads to it once and within two minutes, because the
arguments of a program can be read by everybody on the computer. The terminal shows the connect link too. It
never shows the public address by itself, which is not what friends need: their link comes from Share in the
editor.

**An address of one's own** (`--url`) can work for everybody but the computer it leads to, since many
routers do not lead back in to the address they have outside. It is asked for a minute. After that it
stands, the connect link is shown, and the command says that the address could not be reached from here.

**While it runs** the address is asked every 15 seconds. A tunnel is started again when it ends, when it has
brought no address that leads here within a minute, or when its address fails eight times in a row while the
computer is online. The waits before that grow from two seconds to two minutes. The time a computer slept
does not count. When the address is another one than before, the command says so, because links from before
then lead nowhere. An address of one's own is only reported when it goes silent and when it is back.

**Programs from elsewhere.** `cloudflared` is taken from `PATH`. Where there is none, the command asks, gets
the newest release from Cloudflare's repository on GitHub and compares it with the SHA-256 GitHub names for
it. When GitHub does not say, that check is left out and the terminal says so. The first start after 60 days
gets a newer one. Settings for other tunnels on the computer do not reach it: neither
`~/.cloudflared/config.yml` nor the variables that begin with `TUNNEL_`, except the two about getting through
the network (`TUNNEL_TRANSPORT_PROTOCOL`, `TUNNEL_EDGE_IP_VERSION`).

**`~/.tandem`**, or the folder in `TANDEM_HOME`, is closed to other users and holds what the command needs
besides the projects:

```
data/              the projects, for the build from the free site (see "Data layout")
bin/               the downloaded cloudflared
cloudflared.yml    an empty configuration for it
address            the public address each server here had last, by server id
tunnel.log         what the tunnel and the server said since the last start, at most 5 MB; keys are blanked out
app/, node/        share.mjs, and a Node.js if the computer had none: put there by share.sh and share.ps1
```

Ctrl+C, `SIGTERM` and closing the window all end the tunnel, write every open document and exit with `0`.
The exit code is `1` when the command could not start, when something could not be saved, and when it was
told to stop a second time while it was still at it.

## Data layout

```
<DATA_DIR>/
  secret                        32 random bytes, mode 0600 — signs all tokens
  identity                      the server's private key, mode 0600 — see "Identity"
  create-key                    the key for new projects, mode 0600 — only the share command makes it
  lock                          { pid, port, host, url } of the server that is using the directory, and
                                `ending`, a time in ms, while that one is shutting down
  projects/<projectId>/
    meta.json                   { createdAt, updatedAt, name }   (timestamps in ms)
    project.snapshot            full Yjs state of the project document, with a checksum
    project.log                 updates received since that snapshot
    review.snapshot, review.log the same for the review document
    versions.json               VersionInfo[], each with `assets`: the media files it refers to
    versions/<versionId>.bin    the same as a snapshot, of the project document at that version
    media/<assetId>             a finished asset
    media/<assetId>.json        { size, type, completedAt }
    media/<assetId>.part        an upload in progress
    unreferenced.json           { <assetId>: when nothing was first found to refer to it }
  deleted/<projectId>           { deletedAt } — the project was deleted by its owner
```

Backing up means copying the directory; restoring means copying it back. Stop the server for either. A
backup that has to be made while it runs copies the `*.log` files before anything else: what is changed goes
from the log into the snapshot, and is in neither copy when the log is copied after that. Keep `secret` with
it, or every existing link stops working, and `identity`, or editors that know this server by it take it for
another.

Stop the server before you move the directory or put a copy in its place. If that happens while it runs,
nothing is lost: it never makes the folder anew, goes on writing to the logs that are open wherever they
are now, and empties a log only when it is still the file beside the snapshot it has just written. A move to
another disk is a copy that is then deleted here. The server notices that its logs are gone, keeps every
open document in memory, says so, and writes it whole once the folder is back. So put the folder back
before you stop the server: what it cannot write anywhere by then is lost with it. While
`projects` is missing, because it was moved or its disk is gone, every request for a project and every new
one is answered `503`, not `404`, so that no editor takes its links for dead.

**Documents.** Incoming updates are appended to the log within ~100 ms (one write + fdatasync per batch).
A log record is `u32 length | u32 CRC-32 | Yjs update`. When the log passes 1 MiB, when a room is unloaded
(30 s after its last client left) and on shutdown, the document is compacted: a new snapshot is written
to a temp file, fsynced and renamed into place, then the log is emptied. Loading applies the snapshot and
replays the log; a torn last record (crash mid-write) is detected by length/checksum and cut off. Because
Yjs updates are idempotent, a crash between "snapshot renamed" and "log emptied" is harmless. A record that
is damaged in any other way is left out, and reading goes on at the next one whose length and checksum are
right. The log as it was is then kept as `project.log.damaged-<ms>` and named in the server's output; on a
full disk it stays in use as it is until there is room for a snapshot, and is kept under that name then. What
the same person changed after the damaged record waits in the document until somebody connects who still
has the missing change. A snapshot is the state as one Yjs update, `TdCk`, and `u32 CRC-32` of the state;
Yjs reads an update from the front, so an older server or a tool that hands it the whole file reads it
as well, and a file without the last eight bytes, from such a server, is taken as it is. A snapshot that
is damaged is never overwritten: the room refuses to load instead, and the output names the file. Put it
back from a backup, or stop the server and put a copy of the newest file under `versions/` in its place.
Changes that cannot be written, because the disk is full, are kept in memory and tried again every second.
After two seconds of that the people in the project are told (the control message `stored`), and again once it is over.
The document is not unloaded before they are on disk, also when nobody is connected to it any more; only
the end of the server gives them up. After any other failure to write, the document is written whole and
its log opened anew, since a file on a disk that was away for a moment may never work again.

**Versions.** `POST …/versions` stores the current project document. In addition an `auto: true` version
named "Auto-save" is taken every `AUTO_SNAPSHOT_MS` while the document has changed since the last version of
either kind, and once more when a changed project is unloaded or the server shuts down, so the end of every
editing session is captured. At most 50 automatic versions are kept per project; named versions are never
pruned. Any version can be deleted by the owner or an editor (`DELETE …/versions/:versionId`). A version
whose file is damaged is not handed out (`500`), as restoring it would put a project nobody made in the
place of the one there is. A `versions.json` that is damaged is kept as `versions.json.damaged-<ms>` and
made anew from what can still be read of it and from the files under `versions/`. Those it no longer names
are listed as "Recovered version", with the time of the file, and are never pruned. One that is missing
while there are versions counts as damaged. So does a `meta.json` that is missing, and a damaged one counts
as one without a name, which the next change to the project writes anew.

**Media.** `PUT` appends the body to `<assetId>.part` if `Upload-Offset` equals the bytes already stored
(otherwise `409` with the real offset), and renames it to `<assetId>` once `Upload-Length` bytes are there.
Each chunk is fsynced before the `204`. If a connection dies mid-chunk, the bytes that arrived are kept;
`HEAD` reports where to resume (`HEAD …?probe` answers offset 0 instead of `404` when nothing is stored yet).
A new `PUT` for an asset supersedes one that is still open for it. A `.part` file that has not been
written to for `UPLOAD_EXPIRY_DAYS` is deleted (checked at startup and once a day); the upload then
starts over. Both this and the time below begin anew when the clock of the computer is put forward while
the server runs, which it notices by the time since the computer was started (`clock.ts`). A clock that is
set between two runs looks like a computer that was off for as long, and is believed.

**Unused media.** A finished asset is deleted once nothing can need it any more: no asset of the project
document and no stored version refers to it. Taking a file out of a project does not delete it, since an
undo or a version brings the asset back. The server goes through the media of every project at startup
and once an hour. A file that nothing refers to is noted in `unreferenced.json` the first time it is found
so. The note is dropped the moment the document refers to the file again, whether or not a sweep comes by
while it does, and by the next sweep that finds the file in a version. The file is deleted when its note
and the end of its upload are both `UNUSED_MEDIA_EXPIRY_HOURS` old, which is up to two hours more than
that after it was last referred to. A file uploaded before the edit that adds its asset has arrived is new,
and safe for that reason. What a version refers to is recorded when it is made (for a version from before
that, read from its content once), so the document is only read for projects that hold a file no version
refers to, from memory if the project is open and from disk otherwise. A project whose document or
versions cannot be read at the moment keeps all its media, and so does one in which a change waits for
another that a damaged log has lost: it may be the one that adds the file. A file that was deleted answers like one that
was never uploaded: `404`, and offset 0 to `HEAD …?probe`.

**Deleted projects.** `DELETE /api/projects/:id` with the owner's token removes the project's directory and
everything in it: both documents, every version, every media file. What stays is `deleted/<projectId>`,
written before the first file goes. It finishes a deletion that a crash cut short (at the next start) or
that a file stood in the way of, because another program had it open (within the hour), keeps the id from
ever being given to another project (the old links are still signed for it), and lets the server tell
whoever comes back with such a link what happened: `410` instead of `404`. Connections that are open when a
project is deleted are closed with code `4410` and nothing they still send is taken; uploads and downloads
under way are cut off.

Only one server process may use a data directory at a time. A second one refuses to start and names the
first. It goes by `lock`: when the process in it is alive on this computer and a Tandem answers at its
address, the directory is in use. So it is when something there takes the connection and says nothing, as a
server that was put to sleep with Ctrl+Z does. A server that is shutting down has closed its port and still
writes: a start waits until its note is gone, or until nobody has renewed it for half a minute. When the computer has another name
than in the note, which a laptop can get from each network it joins, the process number means nothing, and
the directory is in use if the server at the note's port on this computer signs for the `identity` in it, or
says nothing while a process with that number is alive.
Anything else is what a killed server left behind, and is ignored. Two computers that share one directory
are not told apart. `secret`, `identity`, `create-key` and `lock` appear whole or not at all, so a start
that is interrupted or finds the disk full leaves nothing that keeps the next one from working. A server
that is killed while it writes can leave a `*.tmp` behind. The next write to the same file takes it over,
and any that is more than an hour old is removed at the start and once a day.

## Who may make projects

By default anyone who reaches the server may store projects on it, and with `TANDEM_OPEN_CREATE=false`
nobody. `TANDEM_CREATE_KEY` is the way in between: `POST /api/projects` then needs
`Authorization: Bearer <key>` and answers `401` without a key and `403` with a wrong one. The key counts in
that header only, never in an address. It opens no project. It has 32 to 200 characters of `A-Za-z0-9_-`,
and the server does not start with one that is shorter or has others in it. To make one:

```sh
node -p "crypto.randomBytes(32).toString('base64url')"
```

An editor gets the key from a link. For the one this server serves that is
`https://tandem.example.com/app/#/connect?k=<key>`: whoever opens it and presses Connect can share projects
from that browser from then on. The share command makes its own key and hands it over in the same way.

## Identity

The address of a server can change, and whoever has the old address next can answer there. So a server has
a key pair of its own (P-256, made on the first start, kept in `identity`), and `POST /api/identity` lets a
client find out who answers before it hands over a token or the create key. The client sends
`{ address, nonce }`: the origin it dialled and something random. The server answers `{ server, signature }`:
its public key and a signature over `tandem-server-v1`, the address and the nonce, one to a line. The first
16 bytes of the SHA-256 of the public key, as 22 characters of base64url, are the **server id**. It stays
the same wherever the server is reached.

A server signs only for its own addresses, so that nobody can pass a question on to it and use the answer:

- its public address (`PUBLIC_URL`), whatever `Host` says, because proxies rewrite that;
- `http://localhost:<port>`, but only for a request made on the same computer with nobody in between: from a
  loopback address, with that very `Host`, and without `X-Forwarded-For`, `Forwarded` or `CF-Connecting-IP`.

For any other address it answers `421`. A malformed request is `400`, one that is not sent as
`application/json` `415`, and more than 600 a minute from one client address `429`. Direct requests from
the same computer are counted by themselves, so that visitors who arrive through a tunnel cannot use up
what the editor of its owner needs. No token is needed. `checkIdentity` in `packages/core` is the client's half.

## Editors of different builds

A page that is open keeps running the build it was loaded with, so the people in one project can be
on different builds for hours. The project document says which layout it is written in (`schema` in
its `meta` map: 1, 3 from the first compound clip on or from the first setting that gets a key of its
own, and 4 or 5 from the first thing that a build which reads 3 or 4 would show or play as something
else; the editor never lowers it), and an editor says which is the newest layout it reads when it
connects: `/ws/:projectId/project?t=…&schema=5`. One that says nothing reads layout 1: every build from before
the parameter existed.

The server never hands the project document to a client that reads less than the document is
written in, and takes nothing from it. A build that does not know what a compound clip is would
show the project wrongly, and what it wrote back would be the project without them. One that knows
nothing of settings with keys of their own would show, and copy, a clip without them.

- **When it connects** it is told `{ "type": "error", "code": "SCHEMA_TOO_NEW", "message": … }` and the
  socket is closed with code `4426`. The message is
  `this project needs a newer version of Tandem: reload the page`. It gets no greeting and not a
  byte of the document, takes no place in the room and costs nobody theirs.
- **A client that names no schema at all** has the upgrade itself refused instead: status `426` and
  the same message as `{ "error": … }`. The builds that send no parameter take a close code they do
  not know for a dropped line and would be back about twice a second for as long as the page is
  open. A socket that does not open is what they back off from: such a page waits about 0.6, 1.1,
  1.9, 3.5, 6.3 and 11 s between its first knocks and 15 s from then on (each ± 25 %), asks
  `GET /api/projects/:id` once per knock from the third on, and shows that it is waiting for the
  server.
- **When the document moves to a newer layout while it is connected**, the client is sent the same
  control message and closed with `4426` before the change that moved the document is passed on to
  anyone, whether it named a schema or not. Its place in the room and its presence entry are free
  at once, and a copy of the document that was still waiting to be sent to it is not sent.

The server compares with the lower of what the document says and the newest layout it knows itself
(`SCHEMA_VERSION` in `packages/core`), so a client that names more than the server knows is let in,
and a document that claims a layout nobody has heard of shuts out nobody who reads the newest one.
When a change raises the number above that, the server puts it back to the newest it knows with a
change of its own, because an editor lets nobody edit a document that claims a newer layout than its
own. It goes by the document as it stands, not by what it once said: a lower number that somebody
writes in the place of a higher one they have is left there. A number that gets lost is put back,
though, by a change of the server's own as well. That is the higher one of two that were written by
people who had not heard of each other, when the document keeps the lower, and the one that a change
takes away which is not part of the document yet (see below). The parameter is read leniently and
never refused as such: only a plain decimal number counts, a fraction is cut off, anything else
(empty, negative, not a number) reads as 1, and of a parameter given several times the lowest
reading counts.

A change that reaches the server before the one it builds on is no part of the document yet. Yjs
keeps it beside the document and writes it into every copy of the document it hands out, and it
can be the very change that moves the document on, of which the document says nothing until it is
in. So a client that reads less than the server knows is handed the project document without what
is set aside. Once that is placed it is passed on to the client like any change, unless the
document has moved on with it. Where Yjs can place the beginning of such a change and not the rest,
the beginning says so: the editor writes `schema` before anything that takes the layout it names.

The review document and presence are the same in every layout: `/ws/:projectId/review` is open to
every build, so comments keep arriving in a page that is kept from the project document. The gate
is on the WebSocket only. Versions (`GET …/versions/:versionId`) and media are handed to whoever
holds a link, as before.

The editor does not try again after `4426`: nothing changes until the page is loaded again with a
newer build, and it says so ("This project needs a newer version of Tandem. Reload the page.").

## Limits

Whoever holds a link, a viewer included, makes the server store and send things. Each of them is
bounded, so that the worst a link can do is use up its own allowance. Nothing over a limit is dropped
without a word: the client gets a control message of type `error` with the reason, and where the
connection cannot go on, a close code.

**Documents.** A document may grow to `MAX_PROJECT_DOC_BYTES` / `MAX_REVIEW_DOC_BYTES` (the encoded
size, which is also what is on disk and what a joining client downloads), and to one _struct_ per 16
bytes of that. Structs are Yjs's unit of change and what a document costs in memory: 250 to 700
bytes of heap each, however little they say. Ordinary projects average 13 to 25 bytes per struct, so
for them the two limits come to much the same (one that has been edited a lot reaches the second a
little earlier); a document made of minimal structs is stopped by the second one long before it
reaches the first. The server counts what an update would add before applying it,
including the structs it would cut in two (a few bytes of deletions can cut one struct into
thousands); a subdocument counts as nine structs. A document never shrinks by much: every edit leaves
about 15 bytes behind for good. A 2,000-clip project is a third of a megabyte when new and 1.5 MiB
after 80,000 edits.

- An update that would take a document over its limit is not applied. The sender gets
  `the project document has reached the size this server allows` and close code `1009`; everyone else
  keeps the document as it was. The editor tells the person (its top bar reads “Not saving to the
  server”, with the reason), keeps the change on the device and offers it again once a minute, with
  the same result until the limit is raised. An update is judged by what it adds, also when it
  deletes more than that: replacing most of a document that is over half full does not fit.
- All documents in memory together stay within `MAX_OPEN_DOC_BYTES` (and one struct per 16 bytes of
  it). When that is used up, further projects cannot be opened (the upgrade is refused with `503`) and
  open ones take no changes that need more, until rooms are unloaded. The sender of such a change gets
  `the server has no memory to spare for more document data` and close code `1009`. In the worst case
  a document costs about 40 times its limit in heap, an ordinary one about 15 times its size; the
  default of 1 % of the heap keeps the worst case under half of it. Raise the heap
  (`node --max-old-space-size`) or this limit for a server with many busy projects.
- A document's limit is at most half of `MAX_OPEN_DOC_BYTES`, whatever `MAX_PROJECT_DOC_BYTES` and
  `MAX_REVIEW_DOC_BYTES` say. With the default of 1 % of the heap that is what decides on a heap
  under 6.4 GiB: 10 MiB for a project on a 2 GiB heap.
- A stored document of more than twice the limit, in bytes or in structs, is not loaded: upgrades
  for it are refused with `507`, the log names the project, the file and the settings, and nothing
  is changed on disk. Raise the limit to open it again. (Twice, because the size is kept as an
  estimate between snapshots, and a document this server wrote itself must always load. It always
  fits, since twice a limit is never more than `MAX_OPEN_DOC_BYTES`.) The same goes for a document
  whose snapshot and log together hold more than `MAX_OPEN_DOC_BYTES`, as data written under
  larger limits may: `503` is only ever the answer for a document that will fit once others are
  unloaded.

**Messages.** A connection that may write a document can send messages as large as that document may
be; every other connection 1 MiB, enough to ask for the document and to send presence. A larger
message closes the connection with code `1009` before it is read. What has arrived of messages that
are not complete stays within `MAX_INCOMING_BYTES` for all connections together. When that is used up,
the connection with the most of it is closed, which makes room for the others. So is one whose message
has hardly gone on (under 1 KiB a second) from one heartbeat to the next.

**The disk.** Uploads and named versions have no limit of their own, so they leave `KEEP_FREE_BYTES` of the
disk alone: what does not fit is refused with `507` before any of it is stored. The rest of the disk is for
the documents and their automatic versions, so that nobody can keep the edits of others from being saved. A
project takes 120 named versions an hour from its owner, and as many from everybody else together. One is
written at a time, and with three of them waiting the next request gets `429`. Deleting a project or a
version works on a disk without any room left: the record of a deleted project may then be an empty file,
whose name is all that counts.

**Presence.** A connection publishes one presence entry, under the client id it announced first.
Entries about other ids are not taken: not states (`a connection can announce one presence entry`,
`the entry belongs to another participant`), and not removals either, which clients send when their
own copy timed a peer out; the room notices by itself who left. A client id belongs to the link it
was first announced with, for as long as the room is loaded: a connection opened with the same link
may take the entry over, which is what a tab does when it reconnects, while its old socket still
lingers or after it was away, and nobody with another link gets the id, also not when its entry has
lapsed or its holder is gone (the room remembers the ids of the last thousand or so who left).
Updates over `MAX_PRESENCE_BYTES`, more than 20 a second (40 at once) or more than twice
`MAX_PRESENCE_BYTES` a second are skipped. So is what goes beyond the share of a link: the
connections opened with one link may send 200 updates a second between them (400 at once), and the
updates their entries were last set by may come to `MAX_PRESENCE_BYTES` taken together
(`the connections made with this link already show as much as one link may`), so that a link has a
room relay 20 times `MAX_PRESENCE_BYTES` a second at the very most, on however many sockets. A room
keeps four times `MAX_PRESENCE_BYTES` in all. None of this closes the connection. States must be
JSON objects nested at most 32 levels deep; one that is not closes the connection like any other
malformed message (code `1007`), and no part of that update is kept or relayed. A client is told
who is in the room once the document it asked for has left for it, in one message of at most four
times `MAX_PRESENCE_BYTES`; one that never asks for the document is not told. A member whose
connection is behind is not sent every presence update in between, only the latest states once it
has caught up.

**Sending.** A client that asks for the document again while the answer to its last request is still
on its way gets one more answer when that one has arrived, not one per request. The copies on their
way to all clients together stay within `MAX_SYNC_BACKLOG_BYTES`; when that is used up, further
clients wait in line for theirs (a client that does not read loses its place at the next heartbeat,
after 30 to 60 s). A connection with more than twice its document's limit plus 32 MiB queued is
dropped, and synchronises from scratch when it reconnects.

**Connections.** Open WebSockets are capped per client address and per room; an upgrade over a cap is
refused before the handshake. A full room still admits a participant who outranks someone in it
(viewer < commenter < editor < owner): the most recent connection of the lowest role below theirs is
closed (code `1013`) to make way.

A heartbeat every 30 s ends connections that went away without closing. A connection with nothing
waiting to be sent to it is kept if it answered the last ping or sent anything at all since, and
for two heartbeats after the last of what it was sent has left the server. One that still has
something waiting is kept for as long as it takes some of it between one heartbeat and the next,
however slowly, and for nothing else: a client that sends but does not read is closed at the second
heartbeat.

## Security model

There are no accounts. Access is by **capability token**: whoever holds a token has the role it encodes
on the project it names.

```
token = base64url(JSON { p: projectId, r: role, iat }) + "." + base64url(HMAC-SHA256(payloadB64, secret))
```

Tokens are sent as `Authorization: Bearer <token>` or `?t=<token>` (needed for WebSockets and `<video src>`).
Signatures are compared in constant time, and a token is only accepted for the project id in its payload.

| Role        | Read documents, versions, media | Write `review` doc | Write `project` doc, upload/delete media, create and delete versions | Create invites            | Delete the project |
| ----------- | :-----------------------------: | :----------------: | :------------------------------------------------------------------: | ------------------------- | :----------------: |
| `owner`     |                ✓                |         ✓          |                                  ✓                                   | editor, commenter, viewer |         ✓          |
| `editor`    |                ✓                |         ✓          |                                  ✓                                   | editor, commenter, viewer |         –          |
| `commenter` |                ✓                |         ✓          |                                  –                                   | –                         |         –          |
| `viewer`    |                ✓                |         –          |                                  –                                   | –                         |         –          |

The only `owner` token is the one returned when the project is created; it cannot be minted again.

What the server enforces:

- Every API route and WebSocket upgrade requires a valid token for that project (`401` otherwise), except
  `GET /api/health`, `POST /api/identity`, CORS preflights and `POST /api/projects`. The last is open to
  anyone, unless `TANDEM_CREATE_KEY` asks for a key or `TANDEM_OPEN_CREATE` is off. `GET /api/health` says
  which it is (`create`), and what the public address is, to whoever asks.
- Role checks happen on the server. Document updates from a connection whose role may not write that
  document are dropped — neither applied nor relayed — and the client receives a `readonly` control message.
- Ids (project, asset, version) must match `^[A-Za-z0-9_-]{6,64}$` before they are used in a path; static
  files are confined to their build directory.
- Request limits: JSON bodies 64 KiB, assets `MAX_UPLOAD_BYTES`; project creation 30/hour, invites
  120/hour and deletions (of projects and of versions, counted together) 600/hour per client address
  (in memory, best effort). What a connection may send, and what a room holds and sends on its
  behalf, is bounded as described under "Limits".
- A deleted project is gone for every link to it. Nothing of it can be read afterwards, nothing
  written for it brings it back, and its id is never used again.
- A lesser link cannot be used to keep people out: a full room makes way for whoever outranks someone
  in it, so viewers cannot lock out commenters, commenters cannot lock editors and the owner out of
  the review, and nobody can lock out the owner.
- A participant's presence entry is their own. Nobody holding a different link can rewrite or remove
  it, or take its place while they are away, a connection cannot publish entries for made-up
  participants, and the `role` in an entry is the role of the token it was published with, whatever
  the client wrote there. However many sockets are opened with a link, together they show no more
  than one connection could.
- Uploaded files are served as what they are only if that is video, audio or a raster image (PNG,
  JPEG, WebP, AVIF, GIF). Everything else, HTML and SVG included, is served as
  `application/octet-stream` with `Content-Disposition: attachment`, so opening its address saves a
  file instead of showing a page under this server's name. All of them carry
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.
- The pages themselves (site and editor) are served with a Content-Security-Policy that allows scripts,
  styles, media and connections from their own origin only, `frame-ancestors 'none'` / `X-Frame-Options:
DENY`, and a Permissions-Policy that grants the microphone, the camera and the screen (recording) and nothing else.

What it does **not** do — know this before exposing a server:

- **Tokens do not expire and cannot be revoked individually.** A leaked link is valid until the secret is
  replaced (delete `secret` and restart), which invalidates every token of every project.
- **Tokens in URLs leak** into proxy and access logs and browser history. Responses carry
  `Referrer-Policy: no-referrer`, but treat logs as sensitive, and always use TLS.
- **Presence is only as authentic as the link.** Any participant, viewers included, can publish any
  name and colour, and people who share one link can overwrite each other's presence. Never derive
  permissions from awareness; the role in the `hello` control message is the authoritative one.
- **Editors are trusted with the document.** The server relays Yjs updates without understanding the
  project model, so an editor can write anything into the document, up to its size limit. Uploads have
  no per-project quota, only the per-asset limit, so an editor can fill the disk as far as
  `KEEP_FREE_BYTES` lets uploads go.
- **Commenters are trusted with the review document, all of it.** "Write `review` doc" in the table
  above is meant literally: the server does not know whose comment is whose, so someone with a
  comment link and a raw client can rewrite or delete other people's comments and post under any name.
  The editor only offers people their own comments to delete. Tokens name a role, not a person, so
  this cannot be enforced without per-person links.
- **The limits bound what one link can do, not what many can.** Participants with the same rights can
  still fill a room and keep each other out (viewers other viewers, editors other editors) until they
  leave, and with `TANDEM_OPEN_CREATE=true` anyone can create projects and fill each to its limits:
  the server then refuses to open further documents rather than run out of memory, which is an outage
  for those projects all the same.
- **Deleting is for those who may, and final.** The owner's link deletes the project for everyone, an
  editor's link any version, and neither can be undone from the server: there is no bin. Keep backups
  if that matters. A leaked owner link is a way to delete the project.
- **Little goes by itself.** Automatic versions beyond the fiftieth, abandoned uploads, and media that
  no document and no version has referred to for `UNUSED_MEDIA_EXPIRY_HOURS`. Projects nobody opens
  any more, named versions and the record of deleted projects stay until someone deletes them.
- **No encryption at rest**, and anyone who can read `DATA_DIR/secret` can mint any token. The server
  closes the folders it makes to other users of the computer (mode 0700, not on Windows). It leaves a
  `DATA_DIR` as it is that was there before, and so a `projects` folder made by an older version:
  `chmod -R go= data` closes both.
- With `TANDEM_OPEN_CREATE=true` and no `TANDEM_CREATE_KEY` anyone who can reach the server can create
  projects. With `false` nobody can — create the projects you need first, then switch it off.
- **Health is public.** With the default `CORS_ORIGIN` any website can have a visitor's browser read
  `GET /api/health`, the public address included, from a server that browser reaches.

### When it runs on somebody's own computer

The share command puts a computer at home on the internet for as long as its window is open. Everything
above holds there as well, and this on top:

- **What the connect link gives.** Whoever has it can store projects on that computer while it is sharing,
  and with them fill its disk. It opens no project that is there. `--new-key` ends every connect link from
  before. It is a key and not an invitation: friends get the link that Share in the editor makes. Somebody
  else who is logged in on the same computer can get it too, by opening the address the browser is started
  with before the browser does.
- **Links stay in the browser's history**, the connect link and invite links alike. The editor takes the key
  out of an invite link in the address bar and leaves the connect page when it is done, but the browser has
  noted the address by then, and takes it to a person's other devices where it synchronises its history.
- **The one line trusts the site, at every start.** `share.sh` and `share.ps1` fetch the newest `share.mjs`
  each time, use the one from last time only when they cannot, and run it with the rights of the person who
  pasted the line. The hash of Node.js comes from `nodejs.org` and is compared; `share.mjs` has none to
  compare, only a last line that says it arrived whole. So whoever can publish the site decides what runs:
  the GitHub account it belongs to, and the job that publishes it. In a clone, `pnpm share` runs what is in
  the clone.
- **The tunnel sees what passes through it.** Cloudflare ends the encryption of a quick tunnel at its own
  servers, so what friends send each other is readable there. Whoever does not want that uses `--url` with a
  proxy of their own.
- **An address is not proof of a computer.** The name of a quick tunnel may be somebody else's after it
  ends. An editor without a server of its own (`VITE_SERVER_URL=none`) hands over links and keys only after
  the server has signed for its id. An editor that came from that address cannot do this, since it would
  come from the new owner as well.
- **Friends can only work offline on what stays at one address.** With the clone's own editor and a quick
  tunnel, the friends' copies belong to the address of that day: after the next start the browser takes the
  editor at the new address for another site, and what they changed while the computer was off stays behind
  at the old one. An address that stays the same, or `--editor` with a hosted editor, has no such gap: a new
  link takes their copy along.
- **All project pages of a GitHub account share one origin**, and so one browser storage. Another page of
  the account that publishes the hosted editor could read the links and keys the editor keeps there. Switch
  Pages on for no other repository of that account, or give the site a domain of its own.

## HTTP details worth knowing

- Successful `POST`s answer `200` with JSON; errors are always `{ "error": string }`.
- `GET /api/projects/:id` returns `ProjectInfo` plus the project's `name`. Its `docs` field says, for
  `project` and `review`, whether a connection to that document would be opened right now: `ok`,
  `busy` (it does not fit next to the documents in memory at the moment: the upgrade gets `503`) or
  `too-large` (more is stored than the server loads: `507`, until `MAX_PROJECT_DOC_BYTES`,
  `MAX_REVIEW_DOC_BYTES` or `MAX_OPEN_DOC_BYTES` is raised). It is told from the size of the files and
  loads nothing; a document that is too heavy only in structs shows as `ok` until a connection has
  made the server read it. A full room is not part of it.
- `DELETE /api/projects/:id` (owner) and `DELETE /api/projects/:id/versions/:versionId` (owner, editor)
  answer `204` with no body, also when repeated: deleting a version that is not there is not an error,
  and the owner's second request for a deleted project gets the answer of the first. `429` when the
  address has deleted too much in the hour.
- Every request for a deleted project with a genuine link to it is answered `410` and
  `{ "error": "this project was deleted by its owner" }`, whatever it asks for; without such a link it
  is `401`, as for any project.
- `503` and `{ "error": "the server cannot get at its projects at the moment" }` mean that the folder of
  the projects is not there right now. It says nothing about the project that was asked for.
- `PUT …/media/:assetId` requires both `Upload-Offset` and `Upload-Length`; it answers `204` with
  `Upload-Offset` and `Upload-Complete: 1|0`. Also `400` (bad headers, more bytes than declared), `413`
  (over the limit, or larger than the server's disk takes a file, which is 4 GiB on a FAT32 stick), `507`
  (not enough room on the disk). `DELETE` is idempotent.
- `507` and `{ "error": "the server is out of disk space" }` are the answer to any request that the disk
  has no room for.
- `GET …/media/:assetId` supports one byte range per request (`a-b`, `a-`, `-n`); a multi-range request
  gets the whole file with `200`.
- A WebSocket upgrade that is refused is answered with a normal HTTP status: `401` / `404` when
  authentication fails, `410` when the project was deleted, `426` when the project document is written
  in a newer layout than the client reads and the client named none (see "Editors of different
  builds"), `429` when the address has too many sockets open, `503` when the room is full
  or the server has too many documents open, `507` when the stored document is larger than the server
  loads. Browsers surface all of them only as a failed connection — validate the token with
  `GET /api/projects/:id` first if you need to tell a bad link from a busy server.
- WebSocket close codes the server uses: `1001` shutting down, `1007` malformed message, `1009`
  message too large or document full, `1012` room restarting, `1013` place given to someone of a
  higher role, `4410` the project was deleted by its owner, `4426` the project document is written in
  a newer layout than the client reads. Before `1007`, `1009`, `4410` and `4426` it sends
  `{ "type": "error", "message": … }` (with `"code": "SCHEMA_TOO_NEW"` before `4426`), except to a
  connection that sent a message larger than it may: that one is cut off unread. The same control
  message without a close says that a presence update was skipped.
