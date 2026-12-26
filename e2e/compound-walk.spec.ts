import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  EFFECTS,
  MAIN,
  TRANSITIONS,
  makeClip,
  tracksOf,
  viewOf,
  type Clip,
  type Edit,
  type ID,
  type Marker,
  type Project,
} from '../packages/core/src/index';
import { faults, int, pick, seeded, type Rnd } from '../packages/core/test/compound-random';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/**
 * Compound clips under every command there is. A person can press any key with any selection on
 * any timeline, and no test written by hand goes through all of that. Here the catalogue is walked
 * at random, from a seed, in a project with compound clips: commands, selections, the playhead,
 * going in and out, the library's actions, questions answered either way. After every step the
 * project has to be sound as a whole, the open timeline has to be the one every part of the editor
 * says it is, and nothing may have changed on a timeline that the step was not about.
 */

/** What a step is: one thing a person does. */
type Action =
  | { do: 'cmd'; id: string }
  | { do: 'call'; name: string; args: unknown[] }
  | { do: 'asset'; id: ID }
  | { do: 'select'; ids: ID[] }
  | { do: 'seek'; frame: number }
  | { do: 'track'; id: ID; patch: Record<string, boolean> };

/** The editor after a step, as much of it as the checks look at. */
interface Seen {
  root: Project;
  looking: ID;
  path: ID[];
  selection: ID[];
  transition: ID | null;
  frame: number;
  playing: ID;
  preview: boolean;
  lost: number;
  comments: [string, number][];
  thrown: string | null;
  asked: string | null;
  dialog: boolean;
  canUndo: boolean;
}

/**
 * The commands of the catalogue that are left out of the walk: those that hand over to the
 * operating system or to a panel of their own (a file to pick, a download, a dialog), that run
 * the transport, or that put the keyboard into a title.
 */
const LEFT_OUT = new Set([
  'play',
  'shuttle-back',
  'shuttle-stop',
  'shuttle-fwd',
  'edit-text',
  'add-text',
  'normalize-14',
  'normalize-16',
  'normalize-23',
  'voiceover',
  'ws-edit',
  'ws-color',
  'ws-audio',
  'palette',
  'guide',
  'shortcuts',
  'comments',
  'safe-areas',
  'stats',
  'import',
  'import-captions',
  'create-proxies',
  'toggle-proxies',
  'sample',
  'export',
  'share',
  'save-file',
  'open-file',
  'replace-file',
  'still',
  'export-srt',
  'export-edl',
  'versions',
  'project-settings',
]);

/** The steps that may change a timeline other than the open one, or the open one's place in the project. */
const REACHES_ELSEWHERE = new Set([
  'undo',
  'redo',
  'importSubtitles',
  'deleteSequence',
  'delete-unused-compounds',
  'renameSequence',
  // The frame is one for the whole film, and what no longer fills it may be on any timeline.
  'frame-vertical',
  'frame-square',
  'frame-portrait',
  'frame-wide',
  'fit-all-cover',
  'fit-all-blur',
]);

/** Set the page up for the walk: the catalogue at hand, and one function that makes a step. */
async function prepare(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const t = (window as any).tandem;
    const { COMMANDS } = await import('/src/state/shortcuts.ts' as string);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const look = (thrown: string | null, asked: string | null) => {
      const { session, ui } = t;
      const state = ui.getState();
      return {
        root: session.store.root(),
        looking: session.store.looking(),
        path: state.seqPath.map((l: { seq: string }) => l.seq),
        selection: state.selection,
        transition: state.selectedTransition?.clipId ?? null,
        frame: session.player.getFrame(),
        playing: session.player.getProject().seq,
        preview: state.preview !== null,
        lost: session.store.hiddenClips().length,
        comments: session.review.get().map((c: { id: string; frame: number }) => [c.id, c.frame]),
        thrown,
        asked,
        dialog: !!document.querySelector('.dialog[role=dialog]'),
        canUndo: session.store.canUndo,
      };
    };
    (window as any).__step = async (action: any, yes: boolean) => {
      const { session, ui, cmd } = t;
      let thrown: string | null = null;
      try {
        if (action.do === 'cmd') COMMANDS.find((c: { id: string }) => c.id === action.id).run();
        else if (action.do === 'call') void cmd[action.name](...action.args);
        else if (action.do === 'asset') cmd.addAsset(session.store.get().assets[action.id]);
        else if (action.do === 'select') ui.getState().select(action.ids);
        else if (action.do === 'seek') cmd.seek(action.frame);
        else if (action.do === 'track')
          session.store.commit([{ op: 'updateTrack', id: action.id, patch: action.patch }]);
      } catch (err) {
        thrown = String((err as Error)?.stack ?? err);
      }
      await tick();
      // A question is answered, one way or the other, before anything else is done. It is put up
      // a moment after it is asked: a step that can ask is given that moment.
      let asked: string | null = null;
      const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
      const up = () => document.querySelector('.dialog[role=dialog]');
      for (let i = 0; i < 4 && action.asks && !up(); i++) await frame();
      const dialog = up();
      if (dialog) {
        asked = `${dialog.querySelector('.dialog__title')?.textContent} / ${dialog.querySelector('.dialog__message')?.textContent}`;
        const buttons = dialog.querySelectorAll<HTMLElement>('.dialog__foot button');
        buttons[yes ? buttons.length - 1 : 0].click();
        for (let i = 0; i < 10 && up(); i++) await frame();
        await tick();
      }
      // Typing into a title takes the keyboard, and with it every key of the walk: it ends here.
      if (ui.getState().typing) ui.getState().set({ typing: null });
      if (ui.getState().sourceAsset) {
        // The file that was opened is let load, or fail to, before it is closed: a browser that is
        // slow to begin asks for it afterwards, when it has no address any more, and logs an error.
        const media = document.querySelector<HTMLMediaElement>('.source video, .source audio');
        if (media && media.readyState === 0 && !media.error)
          await new Promise((done) => {
            for (const over of ['loadedmetadata', 'error'])
              media.addEventListener(over, done, { once: true });
            setTimeout(done, 10_000);
          });
        ui.getState().set({ sourceAsset: null, sourceCue: null });
      }
      return look(thrown, asked);
    };
    (window as any).__look = () => look(null, null);
    return COMMANDS.map((c: { id: string }) => c.id);
  });
}

/** The steps that may put a question to the person before they do anything. */
const ASKS = new Set(['take-apart', 'takeApart', 'deleteSequence']);

const nameOf = (action: Action): string =>
  action.do === 'cmd' ? action.id : action.do === 'call' ? action.name : action.do;

const step = (page: Page, action: Action, yes: boolean): Promise<Seen> =>
  page.evaluate(([action, yes]) => (window as any).__step(action, yes), [
    { ...action, asks: ASKS.has(nameOf(action)) },
    yes,
  ] as const);

/** A value as text that is the same for the same contents, whatever order its keys were written in. */
function told(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** What is wrong with the editor after a step, in sentences; none when all is as it should be. */
function wrong(before: Seen, after: Seen, action: Action): string[] {
  const out = faults(after.root).map((f) => `project: ${f}`);
  const p = after.root;
  if (after.thrown) out.push(`threw: ${after.thrown}`);
  if (after.dialog) out.push('a dialog is still open');
  // The open timeline is one thing, whoever is asked.
  const last = after.path.at(-1) ?? MAIN;
  if (after.looking !== last) out.push(`the store looks at ${after.looking}, the path ends on ${last}`);
  if (after.playing !== after.looking) out.push(`the player has ${after.playing}, not ${after.looking}`);
  if (new Set(after.path).size !== after.path.length) out.push(`a compound clip is open twice`);
  for (const seq of after.path)
    if (!Object.hasOwn(p.sequences, seq)) out.push(`${seq} is open and does not exist`);
  if (after.preview) out.push('a preview was left behind');
  // Nothing is selected on another timeline.
  const open = viewOf(p, after.looking);
  const elsewhere = (id: ID): boolean =>
    !open.clips[id] && Object.values(p.sequences).some((s) => Object.hasOwn(s.clips, id));
  for (const id of after.selection) if (elsewhere(id)) out.push(`${id} is selected on another timeline`);
  if (after.transition && elsewhere(after.transition))
    out.push('a transition is selected on another timeline');
  // The sound of a compound clip plays at normal speed, whatever was asked of it.
  for (const s of Object.values(p.sequences))
    for (const c of Object.values(s.clips))
      if (c.seqId != null && c.type === 'audio' && (c.speed !== 1 || c.ramp || c.reverse || c.freeze))
        out.push(`the sound ${c.id} of a compound clip is off normal speed`);
  if (after.lost) out.push(`${after.lost} clips are without a track`);

  // A step is made on the timeline that was open. Every other timeline is as it was, but for the
  // few steps that are about the whole project.
  const name = nameOf(action);
  if (!REACHES_ELSEWHERE.has(name)) {
    for (const [id, s] of Object.entries(before.root.sequences)) {
      if (id === before.looking) continue;
      const now = p.sequences[id];
      if (!now) out.push(`${id} is gone, and ${before.looking} was open`);
      else if (told(now) !== told(s)) out.push(`${id} changed, and ${before.looking} was open`);
    }
  }
  // Markers and comments are the main timeline's: nothing done inside a compound clip moves one.
  if (before.looking !== MAIN && name !== 'undo' && name !== 'redo') {
    if (told(p.markers) !== told(before.root.markers)) out.push('a marker changed from inside');
    if (told(after.comments) !== told(before.comments)) out.push('a comment moved from inside');
  }
  return out;
}

/** The next step, chosen from what is there to act on. */
function choose(rnd: Rnd, seen: Seen, commands: string[], files: ID[], lut: ID): Action {
  const p = seen.root;
  const open = viewOf(p, seen.looking);
  const clips = Object.values(open.clips);
  const compound = clips.filter((c) => c.seqId != null);
  const tracks = Object.values(open.tracks);
  const seqs = Object.keys(p.sequences).filter((id) => id !== MAIN);
  const ends = clips.flatMap((c) => [
    c.start,
    c.start + Math.floor(c.duration / 2),
    c.start + c.duration - 1,
  ]);
  const dice = rnd();
  if (dice < 0.2 && clips.length) {
    // What is selected decides what most commands do: a compound clip's picture, its sound, both,
    // any clips, all of them.
    const kind = int(rnd, 6);
    if (kind < 3 && compound.length) {
      const one = pick(rnd, compound);
      const both = compound.filter((c) => c.linkId != null && c.linkId === one.linkId).map((c) => c.id);
      return { do: 'select', ids: kind === 0 ? [one.id] : kind === 1 && both.length ? both : [one.id] };
    }
    if (kind === 5) return { do: 'select', ids: clips.map((c) => c.id) };
    const some = clips.filter(() => rnd() < 0.35).map((c) => c.id);
    return { do: 'select', ids: some.length ? some : [pick(rnd, clips).id] };
  }
  if (dice < 0.32) return { do: 'seek', frame: ends.length && rnd() < 0.8 ? pick(rnd, ends) : int(rnd, 400) };
  if (dice < 0.4 && compound.length)
    return { do: 'call', name: 'openCompound', args: [pick(rnd, compound).id] };
  if (dice < 0.44 && seqs.length) return { do: 'call', name: 'openSequence', args: [pick(rnd, seqs)] };
  if (dice < 0.5) return { do: 'call', name: 'backToParent', args: [1 + int(rnd, 2)] };
  if (dice < 0.7) {
    const calls: Action[] = [
      { do: 'call', name: 'setSpeed', args: [pick(rnd, [0.5, 1, 2])] },
      { do: 'call', name: 'setReverse', args: [rnd() < 0.5] },
      { do: 'call', name: 'setDuration', args: [10 + int(rnd, 80)] },
      { do: 'call', name: 'moveTo', args: [int(rnd, 300)] },
      { do: 'call', name: 'makeIndependent', args: [] },
      { do: 'call', name: 'takeApart', args: [] },
      { do: 'call', name: 'addText', args: [{ content: 'Walked' }] },
      { do: 'call', name: 'addSolid', args: ['#00ff00'] },
      { do: 'call', name: 'addAdjustment', args: [] },
      { do: 'call', name: 'applyEffect', args: [pick(rnd, EFFECTS).id] },
      { do: 'call', name: 'applyTransition', args: [pick(rnd, TRANSITIONS).id] },
      { do: 'call', name: 'applyLut', args: [lut] },
      { do: 'call', name: 'importSubtitles', args: ['1\n00:00:01,000 --> 00:00:02,000\nWalked\n'] },
      { do: 'call', name: 'seekMain', args: [int(rnd, 300)] },
      { do: 'asset', id: pick(rnd, files) },
    ];
    if (seqs.length) {
      const seq = pick(rnd, seqs);
      calls.push(
        { do: 'call', name: 'addCompound', args: [seq] },
        { do: 'call', name: 'addCompound', args: [seq] },
        { do: 'call', name: 'duplicateSequence', args: [seq] },
        { do: 'call', name: 'renameSequence', args: [seq, `Named ${int(rnd, 9)}`] },
        { do: 'call', name: 'deleteSequence', args: [seq] },
      );
    }
    if (clips.length) {
      const c = pick(rnd, clips);
      calls.push({ do: 'call', name: 'replaceClip', args: [c.id, pick(rnd, files)] });
      calls.push({ do: 'call', name: 'takeApart', args: [c.id] });
      calls.push({ do: 'call', name: 'makeIndependent', args: [c.id] });
    }
    if (tracks.length) {
      const t = pick(rnd, tracks);
      const flag =
        t.kind === 'audio' ? pick(rnd, ['locked', 'muted', 'solo']) : pick(rnd, ['locked', 'hidden']);
      calls.push({
        do: 'track',
        id: t.id,
        patch: { [flag]: !(t as unknown as Record<string, boolean>)[flag] },
      });
      if (rnd() < 0.3) calls.push({ do: 'call', name: 'removeTrack', args: [t.id] });
    }
    return pick(rnd, calls);
  }
  return { do: 'cmd', id: pick(rnd, commands) };
}

/**
 * A project with a film, a LUT and a few clips of known names on it: in this browser only, or
 * `shared` through the server when there is one.
 */
async function stage(page: Page, shared = false): Promise<{ files: ID[]; lut: ID }> {
  if (!shared) await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'tone.ogg', 'warm.cube']);
  const p: Project = await page.evaluate(() => (window as any).tandem.session.store.root());
  const files = Object.fromEntries(Object.values(p.assets).map((a) => [a.name, a.id]));
  const { video, audio } = tracksOf(p);
  const solid = (id: ID, track: ID, start: number, fill: string): Clip =>
    makeClip('solid', track, {
      id,
      start,
      duration: 60,
      name: 'Solid',
      fit: 'stretch',
      shape: { ...DEFAULT_SHAPE, kind: 'rect', w: 1, h: 1, fill },
    });
  const film = { assetId: files['testsrc.mp4'], linkId: 'lk' };
  const edits: Edit[] = [
    makeClip('video', video[0].id, { id: 'film', start: 0, duration: 60, ...film }),
    makeClip('audio', audio[0].id, { id: 'sound', start: 0, duration: 60, ...film }),
    solid('red', video[0].id, 60, '#ff0000'),
    solid('blue', video[0].id, 150, '#0000ff'),
    makeClip('text', video[1].id, {
      id: 'title',
      start: 60,
      duration: 60,
      name: 'Text',
      fit: 'none',
      text: { ...DEFAULT_TEXT, content: 'Title' },
    }),
    makeClip('audio', audio[0].id, { id: 'tone', start: 150, duration: 60, assetId: files['tone.ogg'] }),
  ].map((clip) => ({ op: 'addClip', clip }));
  const marker = (id: ID, frame: number): Marker => ({ id, frame, name: id, color: '#f59e0b', note: '' });
  edits.push({ op: 'setMarker', marker: marker('m1', 30) }, { op: 'setMarker', marker: marker('m2', 200) });
  await page.evaluate((edits) => {
    const { session } = (window as any).tandem;
    session.store.commit(edits);
    const u = session.getMeta().user;
    for (const frame of [20, 100, 250])
      session.review.add({
        frame,
        text: `at ${frame}`,
        authorId: u.id,
        authorName: u.name,
        authorColor: u.color,
        x: null,
        y: null,
      });
  }, edits);
  return { files: [files['testsrc.mp4'], files['tone.ogg']], lut: files['warm.cube'] };
}

/**
 * How every walk begins: a compound clip of the film and its sound, a second clip of it, and a
 * compound clip made inside it. There is then every kind of clip to act on from the first step.
 */
async function begin(seen: Seen, run: (action: Action, before: Seen) => Promise<Seen>): Promise<Seen> {
  const first: Action[] = [
    { do: 'select', ids: ['film', 'red'] },
    { do: 'cmd', id: 'make-compound' },
    { do: 'seek', frame: 300 },
  ];
  for (const action of first) seen = await run(action, seen);
  const [outer] = Object.keys(seen.root.sequences).filter((id) => id !== MAIN);
  const second: Action[] = [
    { do: 'call', name: 'addCompound', args: [outer] },
    { do: 'call', name: 'openSequence', args: [outer] },
    { do: 'select', ids: ['red'] },
    { do: 'cmd', id: 'make-compound' },
    { do: 'call', name: 'backToParent', args: [1] },
  ];
  for (const action of second) seen = await run(action, seen);
  expect(Object.keys(seen.root.sequences)).toHaveLength(3);
  return seen;
}

/** The commands that edit and are left out of a walk, which someone who may not edit can still ask for. */
const EDITS_LEFT_OUT = ['add-text', 'normalize-14', 'normalize-16', 'normalize-23'];

/**
 * The catalogue and a walk by someone who may not edit: every command with every clip of the main
 * timeline selected, the same inside a compound clip, then steps at random. Going in and out and
 * selecting are theirs to do. The project stays exactly as it was, and no question is put to them
 * about an edit that would not be made.
 */
async function walkInVain(
  page: Page,
  seed: number,
  steps: number,
  kit: { commands: string[]; files: ID[]; lut: ID },
): Promise<void> {
  const rnd = seeded(seed);
  let seen: Seen = await page.evaluate(() => (window as any).__look());
  const whole = told(seen.root);
  const comments = told(seen.comments);
  const log: string[] = [];
  const run = async (action: Action): Promise<void> => {
    const after = await step(page, action, true);
    log.push(`${log.length}: ${JSON.stringify(action)}`);
    const found: string[] = [];
    if (after.thrown) found.push(`threw: ${after.thrown}`);
    if (after.asked) found.push(`asked: ${after.asked}`);
    if (after.dialog) found.push('a dialog is still open');
    if (told(after.root) !== whole) found.push('the project changed');
    if (told(after.comments) !== comments) found.push('a comment changed');
    const last = after.path.at(-1) ?? MAIN;
    if (after.looking !== last) found.push(`the store looks at ${after.looking}, the path ends on ${last}`);
    if (after.playing !== after.looking) found.push(`the player has ${after.playing}, not ${after.looking}`);
    if (after.preview) found.push('a preview was left behind');
    expect(found, `after\n${log.slice(-12).join('\n')}\n`).toEqual([]);
    seen = after;
  };
  const [outer] = Object.keys(seen.root.sequences).filter((id) => id !== MAIN);
  const all = [...kit.commands, ...EDITS_LEFT_OUT];
  for (const inside of [false, true]) {
    if (inside) await run({ do: 'call', name: 'openSequence', args: [outer] });
    expect(seen.path).toEqual(inside ? [outer] : []);
    const here = seen.looking;
    for (const id of all) {
      if (seen.looking !== here) await run({ do: 'call', name: 'openSequence', args: [here] });
      await run({ do: 'select', ids: Object.keys(viewOf(seen.root, here).clips) });
      await run({ do: 'seek', frame: 30 });
      await run({ do: 'cmd', id });
    }
  }
  for (let i = 0; i < steps; i++) {
    const action = choose(rnd, seen, all, kit.files, kit.lut);
    // A track is switched by the store itself in the walk, not by a command: not a step for here.
    if (action.do !== 'track') await run(action);
  }
}

test.describe('compound clips: every command, at random', () => {
  test.beforeEach(({ page }) => noReloads(page));

  for (const seed of [1, 2, 3]) {
    test(`keeps the project sound and every edit on the open timeline (seed ${seed})`, async ({ page }) => {
      const errors = trackErrors(page);
      const { files, lut } = await stage(page);
      const commands = (await prepare(page)).filter((id) => !LEFT_OUT.has(id));
      const rnd = seeded(seed);
      const log: string[] = [];
      const run = async (action: Action, before: Seen): Promise<Seen> => {
        const yes = rnd() < 0.7;
        const after = await step(page, action, yes);
        log.push(
          `${log.length}: ${JSON.stringify(action)}${after.asked ? ` (${yes ? 'yes' : 'no'}: ${after.asked})` : ''}`,
        );
        const found = wrong(before, after, action);
        expect(found, `after\n${log.slice(-12).join('\n')}\n`).toEqual([]);
        return after;
      };

      let seen: Seen = await page.evaluate(() => (window as any).__look());
      const staged = told(seen.root.sequences);
      seen = await begin(seen, run);

      for (let i = 0; i < 260; i++) seen = await run(choose(rnd, seen, commands, files, lut), seen);

      // Every step taken back, one at a time: the project is sound at each of them, nobody is left
      // inside a compound clip that is gone, and at the end it is the project the walk began with.
      for (let i = 0; i < 600 && seen.canUndo && told(seen.root.sequences) !== staged; i++)
        seen = await run({ do: 'cmd', id: 'undo' }, seen);
      expect(told(seen.root.sequences)).toBe(staged);
      expect(seen.path).toEqual([]);
      expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
    });
  }
});

test.describe('compound clips: every command, without the access to edit', () => {
  // Several hundred steps in two pages: a busy machine takes more than the usual two minutes.
  test.slow();

  test.beforeEach(({ page }) => noReloads(page));

  test('changes nothing in a project that a newer version of Tandem has changed', async ({ page }) => {
    const errors = trackErrors(page);
    const { files, lut } = await stage(page);
    const commands = (await prepare(page)).filter((id) => !LEFT_OUT.has(id));
    const run = async (action: Action): Promise<Seen> => {
      const after = await step(page, action, true);
      expect(after.thrown).toBeNull();
      return after;
    };
    await begin(await page.evaluate(() => (window as any).__look()), run);
    await page.evaluate(() => (window as any).tandem.session.store.doc.getMap('meta').set('schema', 9999));
    await page.waitForFunction(() => (window as any).tandem.session.canEdit === false);

    await walkInVain(page, 11, 120, { commands, files, lut });
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('changes nothing for someone who was invited to view', async ({ page, browser }) => {
    const errors = trackErrors(page);
    const { files, lut } = await stage(page, true);
    const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    const commands = (await prepare(page)).filter((id) => !LEFT_OUT.has(id));
    const run = async (action: Action): Promise<Seen> => {
      const after = await step(page, action, true);
      expect(after.thrown).toBeNull();
      return after;
    };
    const owned = await begin(await page.evaluate(() => (window as any).__look()), run);

    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('viewer'));
    const context = await browser.newContext();
    await noReloads(context);
    const guest = await context.newPage();
    const guestErrors = trackErrors(guest);
    await guest.goto(link);
    await guest.waitForFunction((n) => {
      const s = (window as any).tandem?.session;
      return !!s?.player && Object.keys(s.store.root().sequences).length === n;
    }, Object.keys(owned.root.sequences).length);
    expect(await guest.evaluate(() => (window as any).tandem.session.getMeta().role)).toBe('viewer');
    await prepare(guest);
    await expect
      .poll(async () => told(((await guest.evaluate(() => (window as any).__look())) as Seen).root.sequences))
      .toBe(told(owned.root.sequences));

    await walkInVain(guest, 12, 120, { commands, files, lut });
    // And the owner has the project they had.
    const now: Seen = await page.evaluate(() => (window as any).__look());
    expect(told(now.root.sequences)).toBe(told(owned.root.sequences));
    expect(errors).toEqual([]);
    expect(guestErrors).toEqual([]);
    await context.close();
  });
});
