import { expect, test, type Locator, type Page } from '@playwright/test';
import { noReloads } from './helpers';

/**
 * The editor without a mouse, without a picture of it, and in the colours of a contrast theme: what a
 * screen reader finds, which ways the keyboard has, that it is never lost, and that every state can be
 * seen when the system decides about the colours.
 */

const tandem = <T, A>(page: Page, fn: (t: any, arg: A) => T, arg?: A): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem, ${JSON.stringify(arg)})`) as Promise<T>;
const setUI = (page: Page, patch: Record<string, unknown>): Promise<void> =>
  page.evaluate((patch) => (window as any).tandem.ui.getState().set(patch), patch);
const drawn = (page: Page): Promise<unknown> =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** A project of this browser alone with the sample in it, in the lowest window the editor is made for. */
async function start(page: Page): Promise<void> {
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.context().routeWebSocket(/\/\?token=/, () => {});
  await page.setViewportSize({ width: 1366, height: 650 });
  await page.goto('/');
  await page.locator('.starter').first().click();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await tandem(page, (t) => void t.cmd.loadSample());
  await expect
    .poll(() => tandem(page, (t) => Object.keys(t.session.store.get().clips).length), { timeout: 60_000 })
    .toBe(5);
  await expect(page.locator('.conn')).toHaveText('Saved on this device');
  // The notices of the start go by themselves, and are stops of Tab until then.
  await expect(page.locator('.toast')).toHaveCount(0);
  await seek(page, 200);
}

const seek = (page: Page, frame: number): Promise<void> => tandem(page, (t, f) => t.cmd.seek(f), frame);
const playhead = (page: Page): Promise<number> => tandem(page, (t) => t.session.player.getFrame() as number);

type Kind = 'video' | 'text' | 'audio';
/** Select the first clip of a kind, or nothing. */
const select = (page: Page, kind: Kind | null): Promise<void> =>
  tandem(
    page,
    (t, kind) => {
      const clips = Object.values(t.session.store.get().clips) as any[];
      const first = clips.filter((c) => c.type === kind).sort((a, b) => a.start - b.start)[0];
      t.ui.getState().set({ selection: first ? [first.id] : [] });
    },
    kind,
  );

const FORMS = ['edit', 'color', 'audio'] as const;

/** What has the keyboard: the part of the window it is in, and its name. */
const held = (page: Page): Promise<{ part: string; name: string; box: boolean; ring: boolean }> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const { width, height } = el.getBoundingClientRect();
    return {
      part: el === document.body ? 'lost' : (el.closest<HTMLElement>('[data-part]')?.dataset.part ?? 'none'),
      name: el.getAttribute('aria-label') ?? el.textContent!.trim(),
      box: width > 0 && height > 0 && getComputedStyle(el).visibility !== 'hidden',
      ring: el.matches(':focus-visible'),
    };
  });

test.describe('what a screen reader finds', () => {
  const BAR = (workspace: string) => `
- banner:
  - button "All projects"
  - button "Menu"
  - textbox "Project name": Untitled project
  - button "1920×1080 · 30 fps"
  - toolbar "Edit":
    - button "Undo"
    - button "Redo" [disabled]
    - button "Edit commands"
  - group "Workspace":
${['Edit', 'Colour', 'Audio'].map((w) => `    - button "${w}"${w === workspace ? ' [pressed]' : ''}`).join('\n')}
  - status: Saved on this device
  - button /Your profile, .+/
  - button "Share"
  - button "Export"
- main:
  - heading "Untitled project" [level=1]`;
  const LIBRARY = `
  - region "Library":
    - heading "Library" [level=2]
    - tablist "Library":
      - tab "Media" [selected]
      - tab "Titles"
      - tab "Looks"
      - tab "Effects"
      - tab "Transitions"
    - tabpanel "Media":
      - textbox "Search media"
      - toolbar "Media tools":
        - 'button "Sort media: Newest import first"'
        - button "Import media"
        - button "Remove unused media…"
      - group "Show":
        - button "All 4" [pressed]
        - button "Video 3"
        - button "Audio 1"
      - grid "Media":
        - row "dusk.mp4":
          - gridcell:
            - button "Add dusk.mp4 to timeline"
        - row "fractal.mp4"
        - row "aurora.mp4"
        - row "pulse.ogg"
  - separator "Library width"`;
  const SCOPES = `
  - region "Scopes":
    - heading "Scopes" [level=2]
    - button "Choose scopes": 3 shown
  - separator "Scopes width"`;
  // The way to zoom in on a place belongs to laying the picture out. It takes the room of the choices for the picture.
  const VIEWER = (laysOut: boolean) => `
  - region "Viewer":
    - heading "Viewer" [level=2]
    - toolbar "Playback of the timeline":
      - textbox "Current timecode"
      - button "Go to start"
      - button "Previous edit"
      - button "Play"
      - button "Next edit"
      - button "Go to end"
      - button "Loop playback"${laysOut ? '\n      - button "Zoom"' : ''}
      - button "Mute"
      - button "More viewer controls"
      - button "Full screen"`;
  const PROJECT = `
  - separator "Inspector width"
  - region "Inspector":
    - heading "Inspector" [level=2]
    - tablist "Panels":
      - tab "Inspector" [selected]
      - tab "Comments"
    - tabpanel "Inspector":
      - group "Shape":
        - button "16:9" [pressed]
        - button "9:16"
        - button "1:1"
        - button "4:5"
      - button "Resolution Full HD 1080p · 1920×1080"
      - textbox "Size W": "1920"
      - textbox "Size H": "1080"
      - button "Frame rate 30 fps"
      - textbox "Background picker": "#000000"
      - textbox "Background hex": "#000000"
      - button "Colour SDR · Rec.709"`;
  const VIDEO = `
  - separator "Inspector width"
  - region "Inspector":
    - heading "Inspector" [level=2]
    - tablist "Panels":
      - tab "Inspector" [selected]
      - tab "Comments"
    - tabpanel "Inspector":
      - heading "Clip" [level=3]:
        - button "Clip" [expanded]
      - textbox "Clip name"
      - textbox "Start": 00:00:00:00
      - textbox "Duration": 00:00:04:00
      - heading "Arrange & Move" [level=3]
      - heading "Transform" [level=3]:
        - button "Transform" [expanded]
      - button "Reset transform"
      - button "Toggle keyframe for Position X"
      - textbox "Position X": "0"
      - button "Toggle keyframe for Position Y"
      - textbox "Position Y": "0"
      - button "Toggle keyframe for Scale"
      - button "Unlink scale axes"
      - slider "Scale"
      - textbox "Scale": "100.0"
      - button "Toggle keyframe for Rotation"
      - slider "Rotation"
      - textbox "Rotation": "0.0"
      - button "Fit Fit inside frame"
      - button "Use for all clips"
      - button "Flip horizontally"
      - button "Flip vertically"
      - heading "Opacity & Blend" [level=3]
      - button "Toggle keyframe for Opacity"
      - slider "Opacity"
      - textbox "Opacity": "100"
      - button "Blend mode Normal"
      - heading "Crop" [level=3]
      - heading "Mask" [level=3]
      - heading "Speed" [level=3]
      - heading "Colour" [level=3]
      - heading "Look" [level=3]
      - heading "Effects 1" [level=3]
      - button "Browse effects"
      - switch "Enable Film Grain" [checked]
      - button "Move Film Grain up" [disabled]
      - button "Move Film Grain down" [disabled]
      - button "Remove Film Grain"
      - button "Toggle keyframe for Amount"
      - slider "Amount"
      - textbox "Amount": "0.25"`;
  const wheel = (name: string) => `
        - button "Reset ${name}" [disabled]
        - slider "${name} colour balance"
        - slider "${name} master"`;
  const GRADE = `
  - separator "Colour width"
  - region "Colour":
    - heading "Colour" [level=2]
    - tablist "Panels":
      - tab "Colour" [selected]
      - tab "Comments"
    - tabpanel "Colour":
      - tablist "Grading tools":
        - tab "Wheels" [selected]
        - tab "Curves"
        - tab "HDR"
        - tab "LUT & Input"
      - toolbar "Grade":
        - button "Bypass grade" [disabled]
        - button "Copy grade"
        - button "Paste grade" [disabled]
        - button "Reset grade" [disabled]
      - tabpanel "Wheels":${['Lift', 'Gamma', 'Gain', 'Offset'].map(wheel).join('')}
        - slider "Temp"
        - textbox "Temp": "0.00"`;
  const strip = (track: string) => `
      - group "Track ${track}":
        - slider "Pan, ${track}"
        - slider "Volume, ${track}"
        - textbox "Volume, ${track}": "0.0"
        - button "Add a volume point at the playhead, ${track}"
        - toolbar "Mute, solo and effects, ${track}":
          - button "Mute, ${track}"
          - button "Solo, ${track}"
          - button "EQ, compressor and ducking, ${track}"`;
  const MIXER = `
  - separator "Mixer width"
  - region "Mixer":
    - heading "Mixer" [level=2]
    - tablist "Panels":
      - tab "Mixer" [selected]
      - tab "Comments"
    - tabpanel "Mixer":${strip('A1')}${strip('A2')}
      - group "Master":
        - slider "Volume, master"
        - textbox "Volume, master": "0.0"
        - toolbar "Limiter and loudness, master":
          - button "Limiter, master" [pressed]
          - button "Loudness and limiter"`;
  const LINE = (selected: Kind | null) => {
    const off = selected ? '' : ' [disabled]';
    const is = (kind: Kind) => (selected === kind ? ' [selected]' : '');
    return `
  - separator "Timeline height"
  - region "Timeline":
    - heading "Timeline" [level=2]
    - toolbar "Tools":
      - button "Selection tool" [pressed]
      - button "Blade tool"
      - button "Slip tool"
      - button "Hand tool"
      - button "Split at playhead"
      - button "Delete"${off}
      - button "Ripple delete"${off}
      - button "Snapping" [pressed]
      - button "Ripple editing"
      - button "Linked selection" [pressed]
      - button "Add marker"
      - button "Add title"
      - button "Record voiceover"
    - toolbar "Zoom":
      - button "Zoom out"
      - slider "Timeline zoom"
      - button "Zoom in"
      - button "Fit timeline"
    - toolbar "New tracks":
      - button "Add video track"
      - button "Add audio track"
    - button "Marker First cut, 00:00:04:00"
    - separator "Width of the track names"
    - toolbar "Tracks":
      - group "Track V2":
        - button "Hide, V2"
        - button "Lock, V2"
      - group "Track V1":
        - button "Hide, V1"
        - button "Lock, V1"
      - group "Track A1":
        - button "Mute, A1"
        - button "Solo, A1"
        - button "Lock, A1"
      - group "Track A2":
        - button "Mute, A2"
        - button "Solo, A2"
        - button "Lock, A2"
    - group "Tracks":
      - listbox "Clips on V2":
        - option "Edit in tandem, V2, 0:00.18 to 0:03.18"
      - listbox "Clips on V1":
        - option "dusk.mp4, V1, 0:00.00 to 0:04.00"${is('video')}
        - option "fractal.mp4, V1, 0:04.00 to 0:08.00"
        - option "aurora.mp4, V1, 0:08.00 to 0:12.00"
      - listbox "Clips on A1":
        - option "pulse.ogg, A1, 0:00.00 to 0:12.00"${is('audio')}`;
  };

  test('the three workspaces, with nothing selected and with a clip', async ({ page }) => {
    await start(page);
    const is = (...parts: string[]) => expect(page.locator('body')).toMatchAriaSnapshot(parts.join(''));

    await is(BAR('Edit'), LIBRARY, VIEWER(true), PROJECT, LINE(null));
    await select(page, 'video');
    await is(BAR('Edit'), LIBRARY, VIEWER(true), VIDEO, LINE('video'));

    await setUI(page, { workspace: 'color', selection: [] });
    await is(BAR('Colour'), SCOPES, VIEWER(false), GRADE, LINE(null));
    await select(page, 'video');
    await is(BAR('Colour'), SCOPES, VIEWER(false), GRADE, LINE('video'));

    await setUI(page, { workspace: 'audio', selection: [] });
    await is(BAR('Audio'), LIBRARY, VIEWER(false), MIXER, LINE(null));
    await select(page, 'audio');
    await is(BAR('Audio'), LIBRARY, VIEWER(false), MIXER, LINE('audio'));
  });

  /** What is wrong with the names, the values that are read out and the headings of what is on the screen. */
  const faults = (page: Page): Promise<string[]> =>
    page.evaluate(() => {
      const out: string[] = [];
      const top = document.querySelector('.dialog, .palette') ?? document.body;
      const there = (e: Element) =>
        e.getClientRects().length > 0 &&
        getComputedStyle(e).visibility !== 'hidden' &&
        !e.closest('[aria-hidden="true"]');
      const text = (id: string) => {
        const e = document.getElementById(id);
        return e?.getAttribute('aria-label') ?? e?.textContent ?? '';
      };
      const nameOf = (e: Element) =>
        (
          e.getAttribute('aria-labelledby')?.split(' ').map(text).join(' ') ||
          e.getAttribute('aria-label') ||
          (e as HTMLInputElement).labels?.[0]?.textContent ||
          (e.matches('input, textarea, [role="slider"], [role="separator"]') ? '' : e.textContent) ||
          ''
        ).trim();
      const controls = [
        ...top.querySelectorAll(
          'button, a[href], input, select, textarea, [role="slider"], [role="switch"], [role="tab"], [role="option"], [role="separator"][tabindex], [tabindex="0"]',
        ),
      ].filter(there);
      const seen = new Map<string, number>();
      for (const e of controls) {
        const role = e.getAttribute('role') ?? e.tagName.toLowerCase();
        const region = e.closest('section[aria-label], header, [role="dialog"]')?.getAttribute('aria-label');
        const name = nameOf(e);
        if (!name) out.push(`without a name: ${role}.${e.className} in ${region}`);
        const key = `${region}: ${role} ${name}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      for (const [key, count] of seen) if (count > 1) out.push(`${count} of ${key}`);
      // A drawing is either said to be something or left out: "graphic" by itself helps nobody.
      for (const e of [...top.querySelectorAll('svg, img, [role="img"]')].filter(there))
        if (
          !controls.some((control) => control.contains(e)) &&
          !e.hasAttribute('aria-label') &&
          !e.hasAttribute('aria-labelledby') &&
          !e.hasAttribute('alt')
        )
          out.push(`a picture without a name: ${e.getAttribute('class')} in ${e.parentElement!.className}`);
      for (const e of controls.filter((e) => e.matches('[role="slider"]'))) {
        // What is said has to be what is written beside it, so a bare number does only where it is that.
        const row = e.closest('.row, .strip, .wheel');
        const field = row?.querySelectorAll('.num');
        if (e.hasAttribute('aria-valuetext')) continue;
        const unit = field?.length === 1 && field[0].querySelector('.field__affix')?.textContent;
        const shown = field?.length === 1 && field[0].querySelector('input')!.value;
        if (unit || (shown && Number(shown) !== Number(e.getAttribute('aria-valuenow'))))
          out.push(`${nameOf(e)} says ${e.getAttribute('aria-valuenow')} and shows ${shown} ${unit}`);
      }
      const levels = [...top.querySelectorAll('h1, h2, h3, h4, h5, h6')]
        .filter((h) => h.getClientRects().length > 0)
        .map((h) => ({ level: Number(h.tagName[1]), name: h.textContent }));
      levels.forEach((h, i) => {
        const before = i > 0 ? levels[i - 1].level : top === document.body ? 0 : 1;
        if (h.level > before + 1) out.push(`${h.name} leaves out a level`);
      });
      if (top === document.body) {
        if (levels.filter((h) => h.level === 1).length !== 1) out.push('not one h1');
        for (const region of [...document.querySelectorAll('main section[aria-label]')].filter(there)) {
          const own = [...region.querySelectorAll('h2')].filter((h) => h.getClientRects().length > 0);
          if (own.length !== 1) out.push(`${own.length} h2 in ${region.getAttribute('aria-label')}`);
        }
      }
      return out;
    });

  test('every control has a name of its own, every value its words, and the headings are in order', async ({
    page,
  }) => {
    await start(page);
    for (const workspace of FORMS)
      for (const kind of [null, 'video', 'text', 'audio'] as const) {
        await setUI(page, { workspace });
        await select(page, kind);
        await drawn(page);
        expect(await faults(page), `${workspace}, ${kind}`).toEqual([]);
      }
    await setUI(page, { workspace: 'edit', selection: [] });
    for (const tab of ['Titles', 'Looks', 'Effects', 'Transitions']) {
      await page.locator('[data-part="library"]').getByRole('tab', { name: tab }).click();
      await drawn(page);
      expect(await faults(page), tab).toEqual([]);
    }
    await setUI(page, { workspace: 'color' });
    await select(page, 'video');
    for (const tab of ['Curves', 'HDR', 'LUT & Input']) {
      await page.locator('[data-part="column"]').getByRole('tab', { name: tab }).click();
      await drawn(page);
      expect(await faults(page), tab).toEqual([]);
    }
    await setUI(page, { workspace: 'audio' });
    for (const drawer of ['EQ, compressor and ducking, A1', 'Loudness and limiter']) {
      await page.getByRole('button', { name: drawer }).click();
      await drawn(page);
      expect(await faults(page), drawer).toEqual([]);
      await page.keyboard.press('Escape');
    }
    await setUI(page, { workspace: 'edit' });
    for (const dialog of ['project', 'export', 'shortcuts', 'profile', 'share', 'versions', 'palette']) {
      await setUI(page, { dialog });
      await expect(page.locator('.dialog, .palette').first()).toBeVisible();
      await drawn(page);
      expect(await faults(page), dialog).toEqual([]);
      await setUI(page, { dialog: null });
      await expect(page.locator('.dialog, .palette')).toHaveCount(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const workspace of FORMS) {
      await setUI(page, { workspace });
      await drawn(page);
      expect(await faults(page), `phone, ${workspace}`).toEqual([]);
    }
  });

  test('a comment says whose it is and of which moment, to whoever comes to one of its buttons', async ({
    page,
  }) => {
    await start(page);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      const { id, color } = session.getMeta().user;
      for (const [frame, text] of [
        [30, 'Hold this a little longer'],
        [75, 'Too dark'],
      ])
        session.review.add({ frame, text, authorId: id, authorName: 'Ada', authorColor: color });
      cmd.showPanel('comments');
    });
    await expect(page.locator('[data-part="column"]').getByRole('tabpanel')).toMatchAriaSnapshot(`
      - group "Comment by Ada at 00:00:01:00":
        - button "Jump to 00:00:01:00"
        - text: Hold this a little longer
        - button "Reply"
        - button "Resolve"
        - button "Delete"
      - group "Comment by Ada at 00:00:02:15":
        - button "Jump to 00:00:02:15"
        - text: Too dark
        - button "Reply"
        - button "Resolve"
        - button "Delete"
    `);
  });
});

test.describe('the keyboard', () => {
  test('comes from the first control to the first clip in few presses of Tab, and back', async ({ page }) => {
    await start(page);
    const first = page.getByRole('button', { name: 'All projects' });
    const clip = page.getByRole('option', { name: /^Edit in tandem/ });
    for (const workspace of FORMS) {
      await setUI(page, { workspace });
      await first.focus();
      const names: string[] = [];
      while (names.length < 60 && !(await clip.evaluate((el) => el === document.activeElement))) {
        await page.keyboard.press('Tab');
        const { name, box, ring } = await held(page);
        expect({ name, box, ring }).toEqual({ name, box: true, ring: true });
        names.push(name);
      }
      // Colour and Audio have a panel full of sliders and fields, each of which is a stop of its own.
      expect(names.length, names.join(', ')).toBeLessThanOrEqual(workspace === 'edit' ? 36 : 59);
      const back: string[] = [];
      for (let i = 0; i < names.length; i++) {
        await page.keyboard.press('Shift+Tab');
        back.push((await held(page)).name);
      }
      expect(back).toEqual(['All projects', ...names.slice(0, -1)].reverse());
    }
  });

  test('leaves the arrows to the film after a click, and has them in a row it came to itself', async ({
    page,
  }) => {
    await start(page);
    const split = page.getByRole('button', { name: 'Split at playhead' });
    await split.click();
    await expect.poll(() => tandem(page, (t) => Object.keys(t.session.store.get().clips).length)).toBe(7);
    await expect(split).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => playhead(page)).toBe(201);
    await expect(split).toBeFocused();

    // Away and back with the keyboard, onto the same button.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(split).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('button', { name: 'Hand tool' })).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'Record voiceover' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('button', { name: 'Selection tool' })).toBeFocused();
    expect(await playhead(page)).toBe(201);
  });

  test('goes round the parts of the window with F6, also out of a field, and back to where it was', async ({
    page,
  }) => {
    await start(page);
    const go = async (key: string) => {
      await page.keyboard.press(key);
      const { part, name, box, ring } = await held(page);
      expect({ name, box, ring }).toEqual({ name, box: true, ring: true });
      return part;
    };
    const round = async (key: string, times = 5) => {
      const parts: string[] = [];
      for (let i = 0; i < times; i++) parts.push(await go(key));
      return parts;
    };
    for (const workspace of FORMS) {
      await setUI(page, { workspace });
      await page.getByRole('button', { name: 'All projects' }).focus();
      expect(await round('F6')).toEqual(['library', 'viewer', 'column', 'timeline', 'bar']);
      expect(await round('Shift+F6')).toEqual(['timeline', 'column', 'viewer', 'library', 'bar']);
    }

    await setUI(page, { workspace: 'edit' });
    await page.keyboard.press('Shift+C');
    const field = page.getByPlaceholder('Add a comment at the playhead…');
    await field.fill('half a sent');
    expect(await go('F6')).toBe('timeline');
    // Nobody selected anything, so it is the clip under the playhead that somebody goes there for.
    await page.keyboard.press('ArrowRight');
    const there = await held(page);
    expect(await go('Shift+F6')).toBe('column');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('half a sent');
    expect(await go('F6')).toBe('timeline');
    expect(await held(page)).toEqual(there);
  });

  test('is never lost when what it was on goes away', async ({ page }) => {
    await start(page);
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    const kept = async (part: string, name?: string | RegExp) => {
      await expect.poll(async () => (await held(page)).part).toBe(part);
      const now = await held(page);
      expect(now.box, now.name).toBe(true);
      if (name) expect(now.name).toMatch(name);
    };
    /**
     * Onto a control with the keyboard: what a click left the focus on may go without a word. Not with Tab,
     * which leaves the page behind its last control.
     */
    const onto = async (to: Locator) => {
      await page.keyboard.press('Shift+Tab');
      await to.focus();
      await expect(to).toBeFocused();
    };
    const size = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      await drawn(page);
    };

    // A button that a narrower bar leaves out: the menu that has it then.
    await size(1680, 900);
    await onto(button('View options'));
    await size(1024, 650);
    await kept('viewer', /^More viewer controls$/);
    await size(1366, 650);

    // A panel that stands in another place in another form of the window, a splitter that is not there.
    const inspector = page.locator('[data-part="column"]').getByRole('tab', { name: 'Inspector' });
    await onto(inspector);
    await size(700, 900);
    await kept('column');
    // In a very small window its panel is a tab among others, and the keyboard is on that tab still.
    await size(390, 844);
    await kept('column', /^Inspector$/);
    await onto(page.getByRole('option', { name: /^Edit in tandem/ }));
    await setUI(page, { dockFolded: true });
    await drawn(page);
    await kept('column', /^Timeline$/);
    await setUI(page, { dockFolded: false });
    await size(1366, 650);
    await kept('timeline');
    await onto(page.getByRole('separator', { name: 'Library width' }));
    await size(390, 844);
    await expect.poll(async () => (await held(page)).part).not.toBe('lost');
    expect((await held(page)).box).toBe(true);
    await size(1366, 650);

    // A workspace that has another panel in the place: the button that plays, where the arrow keys are the
    // film's until Tab is pressed.
    const frame = () => page.evaluate(() => (window as any).tandem.session.player.getFrame() as number);
    const sort = button(/^Sort/);
    await onto(sort);
    await page.keyboard.press('Shift+Digit2');
    await kept('viewer', /^Play$/);
    const at = await frame();
    await page.keyboard.press('ArrowRight');
    await expect.poll(frame).toBe(at + 1);
    await kept('viewer', /^Play$/);
    await onto(page.getByRole('slider', { name: 'Temp' }));
    await page.keyboard.press('Shift+Digit3');
    await kept('viewer', /^Play$/);

    // A button that was pressed with the pointer leaves the keys to the film, and holds nothing.
    await page.keyboard.press('Shift+Digit1');
    await sort.click();
    await page.keyboard.press('Escape');
    await expect(sort).toBeFocused();
    await page.keyboard.press('Shift+Digit2');
    await drawn(page);
    expect((await held(page)).part).toBe('lost');
    await page.keyboard.press('ArrowRight');
    await expect.poll(frame).toBe(at + 2);

    // The drawer of a track, closed from inside it.
    await page.keyboard.press('Shift+Digit3');
    const fx = button('EQ, compressor and ducking, A1');
    await onto(fx);
    await page.keyboard.press('Enter');
    await expect(page.locator('.mixer__fx')).toBeFocused();
    await page.keyboard.press('Tab');
    // The tip of the button comes a moment later, and the first Escape only puts that away.
    await expect(page.locator('.tooltip')).toHaveText('Close');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tooltip')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(fx).toBeFocused();

    // A clip that is deleted: its neighbour.
    await setUI(page, { workspace: 'edit' });
    await select(page, 'video');
    await onto(page.getByRole('option', { name: /^dusk/ }));
    await page.keyboard.press('Delete');
    await expect(page.getByRole('option', { name: /^dusk/ })).toHaveCount(0);
    await kept('timeline');
    // The last ones of all: the button that fills an empty timeline. Undone, it is at the clips again.
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await expect(page.locator('.clip')).toHaveCount(0);
    await kept('timeline', /^Add all to the timeline$/);
    await page.keyboard.press('Control+z');
    await kept('timeline', /, V1, /);
    await expect(page.locator('.clip:focus')).toHaveCount(1);
    await page.keyboard.press('Delete');
    await kept('timeline');
  });
});

/** How many of the pixels in two pictures of the same size are not alike. */
const apart = (page: Page, one: Buffer, other: Buffer): Promise<number> =>
  page.evaluate(
    async (pictures) => {
      const [a, b] = await Promise.all(
        pictures.map(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext('2d')!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      let count = 0;
      for (let i = 0; i < a.length; i += 4)
        if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 48)) count++;
      return count;
    },
    [one.toString('base64'), other.toString('base64')],
  );

for (const colorScheme of ['dark', 'light'] as const)
  test(`every state can be seen in a contrast theme, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', colorScheme, reducedMotion: 'reduce' });
    await start(page);
    /** The 24 by 24 pixels around a place, with the pointer away from everything. */
    const look = async (x: number, y: number) => {
      await page.mouse.move(683, 200);
      await drawn(page);
      return page.screenshot({
        clip: { x: Math.round(x) - 12, y: Math.round(y) - 12, width: 24, height: 24 },
        animations: 'disabled',
        caret: 'hide',
      });
    };
    /**
     * That what `change` does is seen on `el`: at its left edge, where the line around it is, or around its
     * middle.
     */
    const seen = async (
      what: string,
      el: Locator,
      change: () => Promise<unknown>,
      where: 'edge' | 'middle' = 'edge',
    ) => {
      const { x, y, width, height } = (await el.boundingBox())!;
      const at = [x + (where === 'edge' ? 2 : width / 2), y + height / 2] as const;
      const before = await look(...at);
      await change();
      expect(await apart(page, before, await look(...at)), what).toBeGreaterThan(20);
    };
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    // Backwards: behind the last clip Tab leaves the page.
    const withKeyboard = async (el: Locator) => {
      await page.keyboard.press('Shift+Tab');
      await el.focus();
    };

    await seen('focus', button('Hand tool'), () => withKeyboard(button('Hand tool')));
    await seen('not pressed any more', button('Snapping'), () => button('Snapping').click());
    await seen('chosen among tools', button('Blade tool'), () => button('Blade tool').click());
    await button('Selection tool').click();
    await seen('chosen among tabs', tab('Titles'), () => tab('Titles').click());
    await seen('chosen among segments', button('Colour'), () => button('Colour').click());
    await button('Edit').click();
    await seen('off', button('Delete'), () => select(page, 'video'), 'middle');

    const clip = page.getByRole('option', { name: /^fractal/ });
    await seen('a clip that is selected', clip, () => clip.click({ position: { x: 60, y: 12 } }));
    await seen('a clip that has the keyboard', clip, () => withKeyboard(clip));

    await seek(page, 200);
    const line = page.locator('.playhead:not(.playhead--peer)');
    await seen('the playhead', line, () => seek(page, 280));
    const zoom = page.getByRole('slider', { name: 'Timeline zoom' });
    await seen(
      'the value of a slider',
      zoom,
      () => tandem(page, (t) => t.ui.getState().set({ ppf: t.ui.getState().ppf * 3 })),
      'middle',
    );

    // A panel has a line around it where its ground is the same as what is beside it.
    for (const part of ['library', 'viewer', 'column', 'timeline'])
      expect(
        await page
          .locator(`[data-part="${part}"]`)
          .evaluate((el) => getComputedStyle(el, '::after').borderTopWidth),
        part,
      ).toBe('1px');
    // So has a clip that shows no ring.
    expect(
      await page.getByRole('option', { name: /^dusk/ }).evaluate((el) => {
        const { content, outlineStyle, position } = getComputedStyle(el, '::after');
        return [content, outlineStyle, position];
      }),
    ).toEqual(['""', 'solid', 'absolute']);
    // A drawing is in the colour of the words, and on the ground they have.
    await page.getByRole('button', { name: 'Arrange & Move' }).click();
    const drawing = page.locator('.way__screen').first();
    const colours = (el: Element) => {
      const { color, backgroundColor } = getComputedStyle(el);
      return [color, backgroundColor];
    };
    expect(await drawing.evaluate(colours)).toEqual(
      await page.locator('[data-part="column"]').evaluate(colours),
    );
    // Clips too narrow for an element are painted, with the same edge around them.
    await select(page, null);
    const zoomed = await tandem(page, (t) => t.ui.getState().ppf);
    await tandem(page, (t) => t.ui.getState().set({ ppf: 0.05, scrollX: 0 }));
    await expect(page.getByRole('option', { name: /^dusk/ })).toHaveCount(0);
    await drawn(page);
    const painted = page.locator('.lane[data-kind="video"] .lane__canvas').last();
    /** How bright the painted clip at the start of the lane is at its edge, and inside it. */
    const light = () =>
      painted.evaluate((canvas: HTMLCanvasElement) => {
        const dpr = canvas.width / canvas.clientWidth;
        const at = (x: number) => {
          const [r, g, b] = canvas
            .getContext('2d')!
            .getImageData(Math.floor(x * dpr), canvas.height / 2, 1, 1).data;
          return (r + g + b) / 3;
        };
        return [at(0.5), at(2.5)];
      });
    const [edge, inside] = await light();
    expect(edge - inside).toBeGreaterThan(80);
    await seen('a narrow clip that is selected', painted, () => select(page, 'video'));
    await tandem(page, (t, ppf) => t.ui.getState().set({ ppf }), zoomed);
    await tab('Media').click();
    // Where the colour is what is shown, the system leaves it as it is.
    const kept = (selector: string) =>
      expect(page.locator(selector).first(), selector).toHaveCSS('forced-color-adjust', 'none');
    for (const content of ['.clip', '.marker', '.asset__thumb', '.avatar', '.viewer__stage'])
      await kept(content);
    // An icon that stands beside words is in their colour, whichever ground the theme has.
    const asText = async (icon: string) =>
      expect(page.locator(icon).first(), icon).toHaveCSS(
        'color',
        await page.evaluate(() => getComputedStyle(document.querySelector('.panel')!).color),
      );
    await page.setViewportSize({ width: 1680, height: 900 });
    await button('Viewer zoom').click();
    await page.mouse.move(840, 200);
    await asText('.menu-item__check svg');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1366, height: 650 });
    await asText('.section__chev');
    await asText('.dock .select svg');

    await button('Audio').click();
    const cap = page.locator('.strip .fader__cap').first();
    await seen('the level of a track', cap, () =>
      tandem(page, (t) => {
        const track = Object.values(t.session.store.get().tracks).find((k: any) => k.kind === 'audio') as any;
        t.session.store.commit([{ op: 'updateTrack', id: track.id, patch: { volume: 0.2 } }]);
      }),
    );
    const mute = page.locator('.strip').getByRole('button', { name: 'Mute, A1' });
    await seen('a track that is muted', mute, () => mute.click());
    await withKeyboard(button('Menu'));
    await page.keyboard.press('Enter');
    const entry = page.getByRole('menuitem', { name: /^Import media/ });
    await expect(entry).toBeFocused();
    await seen('the entry of a menu', entry, () => page.keyboard.press('ArrowDown'));
  });

test('what is small takes the press on 24 pixels', async ({ page }) => {
  await start(page);
  await tandem(page, (t) => {
    const { store } = t.session;
    store.commit([
      { op: 'setMarker', marker: { id: 'near', frame: 125, name: 'Near', color: '#ff0000', note: '' } },
    ]);
  });
  /** Controls that do not have a press 11 pixels to each side of their middle, and what has it. */
  const missed = () =>
    page.evaluate(async () => {
      const out: string[] = [];
      const middle = (e: Element) => {
        const b = e.getBoundingClientRect();
        return [b.left + b.width / 2, b.top + b.height / 2];
      };
      const controls = document.querySelectorAll<HTMLElement>(
        'button, [role="tab"], [role="switch"], [role="option"]',
      );
      for (const e of controls) {
        if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden') continue;
        if (e.closest('[inert]') || e.matches(':disabled')) continue;
        // What a sentence has in it stands in the line, and a clip is drawn as long as it is.
        if (e.matches('.insp__linkbtn, .clip')) continue;
        const name = `${e.getAttribute('aria-label') ?? e.textContent} (${e.className})`;
        if (!e.closest('.ruler, .tl__heads')) e.scrollIntoView({ block: 'center', inline: 'nearest' });
        const [x, y] = middle(e);
        if (!e.contains(document.elementFromPoint(x, y))) {
          out.push(`${name}: its middle`);
          continue;
        }
        for (const [dx, dy] of [
          [-11, 0],
          [11, 0],
          [0, -11],
          [0, 11],
        ]) {
          const at = document.elementFromPoint(x + dx, y + dy);
          if (at && e.contains(at)) continue;
          // At an edge of what it scrolls in or of the ruler there is no more of it.
          const room = e.closest('.ruler, .section__body, .panel__body, .chips')?.getBoundingClientRect();
          if (room && (y + dy >= room.bottom || y + dy <= room.top)) continue;
          // Between two of them the nearer one has it.
          const other = at?.closest('button, [role="slider"], [role="separator"], .th__resize');
          if (other) {
            const [a, b] = middle(other);
            if (Math.hypot(a - x - dx, b - y - dy) <= 11) continue;
            if (other.matches('.th__resize') && Math.abs(b - y - dy) <= 11) continue;
          }
          out.push(`${name}: ${dx}, ${dy} is ${at?.className}`);
        }
      }
      return out;
    });
  await page.addStyleTag({ content: '.asset__add { opacity: 1 !important; transform: none !important; }' });
  for (const workspace of FORMS)
    for (const kind of [null, 'video', 'text', 'audio'] as const) {
      await setUI(page, { workspace });
      await select(page, kind);
      if (kind) await seek(page, 40);
      if (workspace === 'edit' && kind === 'video')
        for (const name of ['Position X', 'Scale'])
          await page.getByRole('button', { name: `Toggle keyframe for ${name}` }).click();
      await drawn(page);
      expect(await missed(), `${workspace}, ${kind}`).toEqual([]);
    }
});
