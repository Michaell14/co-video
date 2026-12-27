import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { newProject, noReloads, trackErrors } from './helpers';

/** How long everything takes that the second person sends. */
const LATE = 400;

/** The settings of the only clip, as a page has them. */
const clip = (page: Page): Promise<any> =>
  page.evaluate(() => Object.values((window as any).tandem.session.store.get().clips)[0]);

/** Everything a page sends to the server from now on gets there `ms` later, in the order it was sent. */
const sendsLate = (page: Page, ms: number): Promise<void> =>
  page.evaluate((ms) => {
    const { send } = WebSocket.prototype;
    WebSocket.prototype.send = function (data) {
      const copy = data instanceof Uint8Array ? data.slice() : data;
      setTimeout(() => this.readyState === WebSocket.OPEN && send.call(this, copy), ms);
    };
  }, ms);

/** Two people in one project that `make`, run in the page of the first, puts one clip into. */
async function two(page: Page, browser: Browser, make: () => void) {
  await noReloads(page);
  const errors = trackErrors(page);
  await newProject(page);
  const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
  test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
  await page.evaluate(make);
  const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));
  const context = await browser.newContext();
  await noReloads(context);
  const other = await context.newPage();
  const otherErrors = trackErrors(other);
  await other.goto(link);
  await other.waitForFunction(() => {
    const s = (window as any).tandem?.session;
    return !!s?.player && Object.keys(s.store.get().clips).length === 1 && s.getMeta().synced;
  });
  // Both have the clip selected, and the second is far away.
  for (const p of [page, other]) {
    await p.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      ui.getState().select(Object.keys(session.store.get().clips));
    });
  }
  await sendsLate(other, LATE);
  const done = async (): Promise<void> => {
    expect([...errors, ...otherErrors]).toEqual([]);
    await context.close();
  };
  return { other, done };
}

/** The track of the slider `name`: the slider by that name is its thumb. */
const sliderOf = (page: Page, name: string): Locator =>
  page.locator('.slider', { has: page.getByRole('slider', { name, exact: true }) }).first();

/** Take hold of a slider at its middle. Returns what drags it to a share of its length, and lets go. */
async function hold(page: Page, slider: Locator) {
  await expect(slider).toBeVisible();
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  const at = (share: number): [number, number] => [box.x + box.width * share, box.y + box.height / 2];
  await page.mouse.move(...at(0.5));
  await page.mouse.down();
  return { to: (share: number) => page.mouse.move(...at(share)), drop: () => page.mouse.up() };
}

const undo = (page: Page): Promise<void> => page.evaluate(() => void (window as any).tandem.cmd.undo());

test.describe('two people at one clip', () => {
  test('one types a title while the other drags its size, and both have done what they did', async ({
    page,
    browser,
  }) => {
    const { other, done } = await two(page, browser, () => {
      const { cmd } = (window as any).tandem;
      cmd.seek(0);
      cmd.addText({ content: 'Title' });
    });
    const field = page.getByRole('textbox', { name: 'Text content' });
    await field.fill('');
    await expect.poll(async () => (await clip(other)).text.content).toBe('');

    const words = 'The words of a title are not its size';
    const thumb = await hold(other, sliderOf(other, 'Size'));
    for (let i = 0; i < words.length; i++) {
      await page.keyboard.type(words[i]);
      await thumb.to(0.5 + (0.4 * (i + 1)) / words.length);
      // Neither the words nor the thumb jump back under the hand that is at work.
      await expect(field).toHaveValue(words.slice(0, i + 1), { timeout: 1000 });
    }
    const dragged = (await clip(other)).text.size;
    expect(dragged).toBeGreaterThan(0.3);
    await thumb.drop();
    for (const p of [page, other]) {
      await expect
        .poll(async () => {
          const { content, size } = (await clip(p)).text;
          return { content, size };
        })
        .toEqual({ content: words, size: dragged });
    }

    // Each takes back their own: the drag is gone, and every word is there.
    await undo(other);
    for (const p of [page, other]) await expect.poll(async () => (await clip(p)).text.size).not.toBe(dragged);
    await expect(field).toHaveValue(words);
    expect((await clip(other)).text.content).toBe(words);
    await done();
  });

  test('one drags Exposure while the other drags Contrast, and the clip has both', async ({
    page,
    browser,
  }) => {
    const { other, done } = await two(page, browser, () => {
      const { cmd } = (window as any).tandem;
      cmd.seek(0);
      cmd.addSolid('#806040');
    });
    for (const p of [page, other]) {
      await p.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'color' }));
    }
    const exposure = await hold(page, sliderOf(page, 'Exposure'));
    const contrast = await hold(other, sliderOf(other, 'Contrast'));
    // The clip had no grade: both of them begin it.
    let [theirs, mine] = [0, 0];
    for (let i = 1; i <= 25; i++) {
      await Promise.all([exposure.to(0.5 + i * 0.015), contrast.to(0.5 - i * 0.015)]);
      const [a, b] = [(await clip(page)).grade.exposure, (await clip(other)).grade.contrast];
      expect(a, `step ${i}`).toBeGreaterThan(mine);
      expect(b, `step ${i}`).toBeLessThan(theirs);
      [mine, theirs] = [a, b];
    }
    await Promise.all([exposure.drop(), contrast.drop()]);
    for (const p of [page, other]) {
      await expect
        .poll(async () => {
          const { exposure, contrast } = (await clip(p)).grade;
          return { exposure, contrast };
        })
        .toEqual({ exposure: mine, contrast: theirs });
    }
    await undo(page);
    for (const p of [page, other]) {
      await expect.poll(async () => (await clip(p)).grade.exposure).toBe(0);
      expect((await clip(p)).grade.contrast).toBe(theirs);
    }
    await done();
  });
});

test.describe('a control that is used before its panel has been drawn again', () => {
  /** Lets the page use a control by its name with a key or a click, in the middle of whatever it is doing. */
  const canPress = (page: Page): Promise<void> =>
    page.evaluate(() => {
      (window as any).__press = (selector: string, key: string) => {
        const el = document.querySelector<HTMLElement>(selector)!;
        if (key === 'click') el.click();
        else el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      };
    });

  // In each of these the change of the other person is in the project already, and the panel shows
  // what was there before it: React draws once the work in hand is done, and the press is part of it.
  test('writes its own setting and sets nothing back that somebody else has set', async ({ page }) => {
    await noReloads(page);
    const errors = trackErrors(page);
    await newProject(page);
    await canPress(page);
    await page.evaluate(() => {
      const { cmd, session, ui } = (window as any).tandem;
      cmd.seek(0);
      cmd.addText({ content: 'Title' });
      const [c] = Object.values(session.store.get().clips) as any[];
      const effect = (id: string) => ({ id, type: 'gaussianBlur', enabled: true, params: { radius: 5 } });
      const text = { ...c.text, stroke: { ...c.text.stroke, enabled: true } };
      const effects = [effect('one'), effect('two')];
      session.store.commit([{ op: 'updateClip', id: c.id, patch: { text, effects } }]);
      ui.getState().select([c.id]);
    });

    // The outline of a title: they set its colour, and it is switched off here.
    const outline = page.locator('[aria-label="Inspector"]').getByRole('switch', { name: 'Outline' });
    if (!(await outline.isVisible())) await page.getByRole('button', { name: 'Text style' }).click();
    await expect(outline).toBeVisible();
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const [c] = Object.values(store.get().clips) as any[];
      const text = { ...c.text, stroke: { ...c.text.stroke, color: '#ff0000' } };
      store.commit([{ op: 'updateClip', id: c.id, patch: { text } }]);
      (window as any).__press('[role="switch"][aria-label="Outline"]', 'click');
    });
    expect((await clip(page)).text.stroke).toMatchObject({ enabled: false, color: '#ff0000' });

    // The order of the effects: they switch both off, and one is moved here.
    await expect(page.getByRole('button', { name: /^Move .+ down$/ }).first()).toBeVisible();
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const [c] = Object.values(store.get().clips) as any[];
      const effects = c.effects.map((e: any) => ({ ...e, enabled: false }));
      store.commit([{ op: 'updateClip', id: c.id, patch: { effects } }]);
      (window as any).__press(
        '[aria-label^="Move"][aria-label$="down"]:not([aria-disabled="true"])',
        'click',
      );
    });
    expect((await clip(page)).effects.map((e: any) => [e.id, e.enabled])).toEqual([
      ['two', false],
      ['one', false],
    ]);

    // The equaliser of a track: they turn up the low band, and the high one is turned up here.
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'audio' }));
    await page
      .getByRole('button', { name: /^EQ, compressor and ducking/ })
      .first()
      .click();
    await expect(page.getByRole('slider', { name: 'EQ high' })).toBeVisible();
    const eq = await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const audio = () =>
        (Object.values(store.get().tracks) as any[])
          .filter((t) => t.kind === 'audio')
          .sort((a, b) => a.order - b.order)[0];
      const bands = { low: 3, mid: 0, high: 0, lowFreq: 120, midFreq: 1200, highFreq: 8000 };
      store.commit([{ op: 'updateTrack', id: audio().id, patch: { eq: { enabled: true, ...bands } } }]);
      (window as any).__press('[aria-label="EQ high"]', 'ArrowRight');
      return audio().eq;
    });
    expect(eq.low).toBe(3);
    expect(eq.high).toBeGreaterThan(0);

    // A grade: they move a zone and the slider under a wheel, and another zone and the wheel's
    // puck are moved here.
    await page.evaluate(() => {
      const { cmd, ui } = (window as any).tandem;
      cmd.seek(0);
      ui.getState().set({ workspace: 'color' });
    });
    await expect(page.locator('[aria-label="Lift colour balance"]')).toBeVisible();
    const patchGrade = (parts: Record<string, unknown>, press: string) =>
      page.evaluate(
        ({ parts, press }) => {
          const { store } = (window as any).tandem.session;
          const [c] = Object.values(store.get().clips) as any[];
          store.commit([{ op: 'updateClip', id: c.id, patch: { grade: { ...c.grade, ...parts } } }]);
          (window as any).__press(press, 'ArrowUp');
          return store.get().clips[c.id].grade;
        },
        { parts, press },
      );
    // The first touch gives the clip its grade.
    await page.getByRole('slider', { name: 'Lift colour balance' }).press('ArrowUp');
    await expect.poll(async () => (await clip(page)).grade?.lift[0]).toBeGreaterThan(0);
    const [r, g, b] = (await clip(page)).grade.lift;
    const { lift } = await patchGrade({ lift: [r, g, b, 0.5] }, '[aria-label="Lift colour balance"]');
    expect(lift[3]).toBe(0.5);
    expect(lift[0]).toBeGreaterThan(r);
    await page.getByRole('tab', { name: 'HDR' }).click();
    await expect(page.getByRole('slider', { name: 'Mid zone' })).toBeVisible();
    const zones = { black: 1, shadow: 0, mid: 0, light: 0, highlight: 0, specular: 0 };
    const after = await patchGrade({ zones }, '[aria-label="Mid zone"]');
    expect(after.zones.black).toBe(1);
    expect(after.zones.mid).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('is true of every slider of the Inspector and the colour page', async ({ page }) => {
    await noReloads(page);
    const errors = trackErrors(page);
    await newProject(page);
    /**
     * Moves each slider inside `root` by a key, right after every other number in the nested values
     * of the clip has been changed. Says which sliders moved nothing, and which numbers were set back.
     */
    const pressAll = (root: string) =>
      page.evaluate(async (root) => {
        const { store } = (window as any).tandem.session;
        const clip = () => Object.values(store.get().clips)[0] as any;
        const numbers = (v: any, at = '', out = new Map<string, number>()) => {
          if (typeof v === 'number') out.set(at, v);
          else if (v && typeof v === 'object')
            for (const k of Object.keys(v)) numbers(v[k], `${at}.${k}`, out);
          return out;
        };
        const changed = (v: any): any => {
          if (typeof v === 'number') return Math.abs(v) < 0.02 ? 0.02 : v * 0.97;
          if (Array.isArray(v)) return v.map(changed);
          if (!v || typeof v !== 'object') return v;
          return Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, changed(inner)]));
        };
        const idle: string[] = [];
        const setBack: string[] = [];
        const sliders = document.querySelectorAll<HTMLElement>(`${root} [role="slider"]`);
        for (const slider of sliders) {
          const { text, mask, shape, grade, effects } = clip();
          const was = numbers(clip());
          const patch = changed({ text, mask, shape, grade, effects });
          store.commit([{ op: 'updateClip', id: clip().id, patch }], { undoable: false });
          const now = numbers(clip());
          const atEnd = slider.getAttribute('aria-valuenow') === slider.getAttribute('aria-valuemax');
          const key = atEnd ? 'ArrowLeft' : 'ArrowRight';
          slider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          const after = numbers(clip());
          const name =
            slider.getAttribute('aria-label') ??
            document.getElementById(slider.getAttribute('aria-labelledby') ?? '')?.textContent ??
            '';
          if (![...now].some(([at, v]) => after.get(at) !== v)) idle.push(name);
          for (const [at, v] of now) {
            if (was.get(at) !== v && after.get(at) === was.get(at)) setBack.push(`${name}: ${at}`);
          }
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        }
        return { sliders: sliders.length, idle, setBack };
      }, root);
    const none = { sliders: expect.any(Number), idle: [], setBack: [] };

    // A title with everything there is switched on, a mask and two effects, and then a shape.
    for (const type of ['text', 'shape']) {
      await page.evaluate(async (type) => {
        const { cmd, session, ui } = (window as any).tandem;
        const { store } = session;
        store.commit(Object.keys(store.get().clips).map((id) => ({ op: 'removeClip', id })));
        cmd.seek(0);
        if (type === 'text') cmd.addText({ content: 'Title' });
        else cmd.addShape('rect');
        const [c] = Object.values(store.get().clips) as any[];
        const on = (v: any) =>
          v &&
          Object.fromEntries(
            Object.entries(v).map(([k, part]: [string, any]) => [
              k,
              typeof part?.enabled === 'boolean' ? { ...part, enabled: true } : part,
            ]),
          );
        const mask = { type: 'rect', x: 0.4, y: 0.5, w: 0.5, h: 0.5, rotation: 9, feather: 0.1, radius: 0.1 };
        const patch = { text: on(c.text), shape: on(c.shape), mask: { ...mask, invert: false } };
        store.commit([{ op: 'updateClip', id: c.id, patch }]);
        cmd.applyEffect('gaussianBlur', [c.id]);
        cmd.applyEffect('glow', [c.id]);
        ui.getState().set({ workspace: 'edit' });
        ui.getState().select([c.id]);
      }, type);
      const inspector = page.locator('[aria-label="Inspector"]');
      await expect(inspector.getByRole('button', { name: 'Mask' })).toBeVisible();
      const closed = inspector.locator('[aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"])');
      while (await closed.count()) await closed.first().click();
      const done = await pressAll('[aria-label="Inspector"]');
      expect(done).toEqual(none);
      expect(done.sliders).toBeGreaterThan(type === 'text' ? 20 : 10);
    }

    // The points of a curve are left out: a curve is one value.
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'color' }));
    await page.getByRole('slider', { name: 'Exposure', exact: true }).press('ArrowRight');
    // A wheel that is moved away from the middle can have a colour at nought by itself.
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const [c] = Object.values(store.get().clips) as any[];
      const wheel = [0.1, 0.1, 0.1, 0.1];
      const grade = { ...c.grade, lift: wheel, gamma: wheel, gain: wheel, offset: wheel };
      store.commit([{ op: 'updateClip', id: c.id, patch: { grade } }]);
    });
    for (const [tab, least] of [
      ['Wheels', 19],
      ['HDR', 6],
    ] as const) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(page.getByRole('slider', { name: tab === 'HDR' ? 'Mid zone' : 'Contrast' })).toBeVisible();
      const done = await pressAll('[role="tabpanel"]');
      expect(done).toEqual(none);
      expect(done.sliders).toBeGreaterThanOrEqual(least);
    }
    expect(errors).toEqual([]);
  });
});
