/**
 * The commands about the shape of the picture and what lies over it: the frame of the project, how
 * clips fit into it, titles that suit it, looks, and the way to the rows of the inspector. They are
 * part of `cmd`, which spreads them in, and take from there what they share with the others: this
 * file imports nothing of `commands.ts`.
 */
import {
  calledIn,
  DEFAULT_TEXT,
  getLook,
  isCompound,
  LOOK_ID,
  lookOf,
  type Clip,
  type Edit,
  type EffectDef,
  type FitMode,
  type ID,
  type Project,
} from '@tandem/core';
import { titleFonts } from '@tandem/engine';
import type { DockTab } from '../features/editor/dockTabs';
import { titleFor, type TextPreset } from '../features/library/titles';
import type { Session } from '../session/session';
import { toast, type ToastAction } from '../ui/core';
import { unlocked } from './edits';
import {
  hasOthersForLook,
  hasPicture,
  isAway,
  isFilm,
  lookEdits,
  lookForAll,
  lookForAllNotice,
  lookNotice,
  lookTargets,
  NOT_HERE,
} from './looks';
import { ROWS, rowTargets, type RowName } from './rows';
import { sayDone, whileDone } from './sayDone';
import {
  barsIn,
  filledNotice,
  fillable,
  fitEdits,
  frameOf,
  offerShape,
  reshaped,
  setFrame,
  shapeNotice,
  SHAPES_TO_MAKE,
  type Filling,
  type ShapeNews,
  type ShapeOffer,
} from './shape';
import { selectedThere } from './selected';
import { useUI, type LibraryTab } from './ui';

/** What the commands here have of those they stand among. */
export interface Shared {
  /** Run `fn` when the project may be edited, and say why not when it may not. */
  editing(fn: (s: Session, p: Project) => void): void;
  session(): Session | null;
  /** The frame of the open timeline the playhead is on. */
  frame(): number;
  /** Open the panel a command is about to use, where it is one tab among others. */
  showPanel(tab: DockTab): void;
  /** The sentence for clips on a locked track. */
  locked: string;
  sayWithUndo(text: string): void;
  addTitle(text: ReturnType<typeof titleFor>['text'], init: Partial<Clip>): void;
  pickFiles(accept: string, multiple: boolean): Promise<File[]>;
  importFiles(files: File[]): Promise<unknown>;
}

const ui = () => useUI.getState();

/** What the two ways to fill the frame are called on a button, and what is to be known before pressing. */
export const FILLINGS: readonly { fit: Filling; label: string; tip: string }[] = [
  {
    fit: 'cover',
    label: 'Fill the frame',
    tip: 'Makes the clips larger until nothing is left free. Their edges are cut off.',
  },
  {
    fit: 'blur',
    label: 'Blurred copy',
    tip: 'Shows each clip whole, on a soft and larger copy of itself.',
  },
];

/** Give the clips of a notice a way to fill the frame, as one step, and say what is so now. */
export function fillWith(s: Session, bars: readonly ID[], fit: Filling): string {
  const r = fitEdits(s.store.root(), bars, fit);
  if (r.edits.length) s.store.commit(r.edits);
  return filledNotice(fit, r.clips, r.locked);
}

/**
 * What to call the clip a look or an effect went on, where it may not be the one that was meant.
 * Nobody pointed at one that was found under the playhead. And a title that was just added is still
 * selected when somebody goes on to the looks and thinks of the film. So is a shot that was worked on a
 * while ago and is `away` from the playhead, when somebody thinks of the one in the picture.
 */
export function doubtful(
  p: Project,
  [id, ...more]: readonly ID[],
  found: boolean,
  away = false,
): string | undefined {
  const c = p.clips[id];
  return more.length === 0 && (found || away || !isFilm(c)) ? calledIn(p, c) : undefined;
}

/** The sentence for a look that has nothing to go on. */
export const NO_CLIP_FOR_LOOK = 'Select a clip, or move the playhead onto one, to give it a look.';
/** The same for an effect. */
export const NO_CLIP_FOR_EFFECT = 'Select a clip, or move the playhead onto one, to give it an effect.';

/**
 * What is told once an effect was added to `ids`. One that changes nothing before a slider is moved
 * says so, and where the sliders are: the inspector has them for the one clip that is selected. One
 * clip that may not be the one that was meant is called by its name, `named`, and `away` says that it is
 * not in the picture now.
 */
export function effectNotice(
  p: Project,
  { name, neutral }: EffectDef,
  ids: readonly ID[],
  selection: readonly ID[],
  named?: string,
  away = false,
): string {
  const added = named ? `${name} added to “${named}”${away ? NOT_HERE : ''}` : `${name} added`;
  if (!neutral) return added;
  if (ids.length > 1)
    return `${name} added to ${ids.length} clips. Select one at a time and move its sliders to see a change.`;
  const shown = selection.filter((id) => p.clips[id] && hasPicture(p.clips[id]));
  return shown.length === 1 && shown[0] === ids[0]
    ? `${added}. Move its sliders in the inspector to see a change.`
    : `${added}. Select the clip and move its sliders to see a change.`;
}

/** Put the keyboard into the search of the library, once the tab that was asked for has been drawn. */
function focusSearch(tries = 12): void {
  requestAnimationFrame(() => {
    const field = document.querySelector<HTMLInputElement>('.lib__search input');
    if (field) field.focus();
    else if (tries > 0) focusSearch(tries - 1);
  });
}

/** The longest a title waits for its typeface before it is made, in milliseconds. */
const PATIENCE = 1000;

export function pictureCommands(shared: Shared) {
  const { editing, session } = shared;

  /** Calls `end` once the frame of the project has another size than it has now. */
  const whileFrame = (s: Session) => (end: () => void) => {
    const { width, height } = frameOf(s.store.root());
    return s.store.subscribe(() => {
      const now = frameOf(s.store.root());
      if (now.width !== width || now.height !== height) end();
    });
  };

  /** Tell of a new frame, and offer to fill it: two buttons that are a choice and can be changed. */
  const sayShape = (s: Session, news: ShapeNews | null): void => {
    const { width, height } = frameOf(s.store.root());
    const sameFrame = whileFrame(s);
    const choice = (chosen: Filling | null): ToastAction => {
      const [first, second] = FILLINGS.map(({ fit, label, tip }) => {
        let now: string | null = null;
        return {
          label,
          tip,
          pressed: chosen === fit,
          run: () => {
            if (session() === s && s.canEdit && news) now = fillWith(s, news.bars, fit);
          },
          next: () => {
            if (now === null) return null;
            const done = whileDone(s);
            const watch = (end: () => void) => {
              const stop = [sameFrame, done].map((begin) => begin(end));
              return () => stop.forEach((leave) => leave());
            };
            return { text: now, action: choice(fit), watch };
          },
        };
      });
      return { ...first, or: second };
    };
    const text = news && shapeNotice(news);
    toast(
      text ?? `The project is now ${width} × ${height}.`,
      'info',
      news?.bars.length ? choice(null) : undefined,
      undefined,
      undefined,
      sameFrame,
    );
  };

  const change = async (s: Session, to: ShapeOffer['to']): Promise<void> => {
    const news = await setFrame(s, to);
    const now = frameOf(s.store.root());
    // Null as an answer may also mean that a newer change has taken the place of this one.
    if (session() === s && now.width === to.width && now.height === to.height) sayShape(s, news);
  };

  const fitThese = (s: Session, ids: readonly ID[], fit: 'contain' | Filling, nothing: string): void => {
    const { edits, clips, locked } = fitEdits(s.store.root(), ids, fit);
    if (edits.length) {
      s.store.commit(edits);
      // Most of them are not to be seen from here, so what was done can be taken back at once.
      shared.sayWithUndo(filledNotice(fit, clips, locked));
    } else toast(locked ? filledNotice(fit, clips, locked) : nothing, 'info');
  };

  return {
    /** Give the project one of the usual shapes. The shorter side stays, so 4K remains 4K. */
    makeShape(shape: keyof typeof SHAPES_TO_MAKE): void {
      editing((s) => {
        const now = frameOf(s.store.root());
        const [w, h] = SHAPES_TO_MAKE[shape];
        const to = reshaped(now, w, h);
        if (to.width === now.width && to.height === now.height)
          toast('The project has this shape already.', 'info');
        else void change(s, to);
      });
    },

    /**
     * After clips have come in: where they are the first pictures of the project and have another
     * shape than it, offer to give it theirs. `before` is the project as it was, and `first` what else
     * there is to say of them, for the same notice. Says whether there was something to offer.
     */
    offerShapeOf(before: Project, created: readonly ID[], first: string | null = null): boolean {
      const s = session();
      const offer = s && offerShape(before, s.store.get(), created);
      if (!s || !offer) return false;
      sayDone(s, first ? `${first} ${offer.text}` : offer.text, 'info', {
        label: offer.button,
        run: () => {
          if (session() === s && s.canEdit) void change(s, offer.to);
        },
        watch: whileFrame(s),
      });
      return true;
    },

    /**
     * Another way to fit, for the selected videos and pictures, or with nothing selected for the one a
     * look would go on, which is selected with it. A compound clip has the size of the frame.
     */
    fitSelected(fit: FitMode): void {
      editing((s, p) => {
        const selection = selectedThere(p, ui().selection);
        const under = selection.length ? null : lookTargets(p, [], shared.frame());
        const chosen = (under?.clips ?? selection)
          .map((id) => p.clips[id])
          .filter((c) => c && isFilm(c) && !isCompound(c));
        const ids = unlocked(
          p,
          chosen.map((c) => c.id),
        );
        if (!ids.length) {
          toast(chosen.length || under?.locked ? shared.locked : 'Select the clips first.', 'info');
          return;
        }
        if (under) ui().select(ids);
        const edits = ids
          .filter((id) => p.clips[id].fit !== fit)
          .map((id): Edit => ({ op: 'updateClip', id, patch: { fit } }));
        const said = filledNotice(fit, ids.length, chosen.length - ids.length);
        if (edits.length) {
          s.store.commit(edits);
          sayDone(s, said, 'info');
        } else toast(said);
      });
    },

    /** Let nothing of the frame be free on any timeline: for each clip that leaves bars, or fills it the other way. */
    fitAll(fit: Filling): void {
      editing((s) => fitThese(s, fillable(s.store.root(), fit), fit, 'All clips fill the frame already.'));
    },

    /**
     * Give the clips of every timeline that stand as they came in the way to fit that `clipId` has.
     * One that is stretched or shown at its own size is left alone: that is about that one picture.
     */
    fitLike(clipId: ID): void {
      editing((s, p) => {
        const fit = p.clips[clipId]?.fit;
        if (fit !== 'contain' && fit !== 'cover' && fit !== 'blur') return;
        fitThese(
          s,
          barsIn(s.store.root(), ['contain', 'cover', 'blur']),
          fit,
          'All clips fit this way already.',
        );
      });
    },

    /**
     * Add a title of the library, made to suit the frame, and go straight to typing it. It is
     * measured, so where its typeface is still to be fetched the title comes with it, or after a
     * second without it.
     */
    addPreset(preset: TextPreset): void {
      editing((s) => {
        const put = (): void => {
          if (session() !== s) return;
          const { text, init } = titleFor(preset, frameOf(s.store.root()));
          shared.addTitle(text, init);
        };
        const fonts = titleFonts([{ ...DEFAULT_TEXT, ...preset.text }]);
        if (!fonts) put();
        else void Promise.race([fonts, new Promise((done) => setTimeout(done, PATIENCE))]).then(put);
      });
    },

    /**
     * Give clips a look, or take theirs off with null: `clipIds`, or else what `lookTargets` finds for
     * the selection and the playhead. A clip that was only found is selected with it. The notice of
     * the next look takes the place of this one, since looks are tried one after the other.
     */
    applyLook(look: string | null, clipIds?: ID[]): void {
      editing((s, p) => {
        if (look !== null && !getLook(look)) return;
        if (clipIds && !clipIds.some((id) => p.clips[id] && hasPicture(p.clips[id]))) return;
        const { clips, found, locked } = lookTargets(p, clipIds ?? ui().selection, shared.frame());
        if (!clips.length) {
          toast(locked ? shared.locked : NO_CLIP_FOR_LOOK, 'info');
          return;
        }
        const edits = lookEdits(p, clips, look);
        if (!edits.length) {
          if (look === null) toast(clips.length > 1 ? 'These clips have no look.' : 'This clip has no look.');
          return;
        }
        s.store.commit(edits);
        if (found) ui().select(clips);
        if (look !== null) ui().set({ revealEffects: [LOOK_ID] });
        const [clip] = clips;
        // One that somebody has pointed at is known to lie elsewhere.
        const away = !clipIds && isAway(p, clips, shared.frame());
        const more = look !== null && clips.length === 1 && hasOthersForLook(s.store.get(), clip);
        sayDone(
          s,
          lookNotice(look, edits.length, doubtful(p, clips, found, away), away),
          'success',
          more
            ? {
                label: 'Use for all clips',
                run: () => {
                  if (session() === s) this.lookForAll(clip);
                },
                // Undone, switched off, or another look is on it by now, or the others have it too: there is
                // nothing left to pass on.
                watch: (end) =>
                  s.store.subscribe(() => {
                    const p = s.store.get();
                    const has = p.clips[clip] && lookOf(p.clips[clip]);
                    if (!has?.enabled || has.params.look !== look || !hasOthersForLook(p, clip)) end();
                  }),
              }
            : undefined,
          'look',
        );
      });
    },

    /**
     * Give every other video, picture and compound clip of the timeline the look of `clipId`, as strong
     * as it is there. Without a clip it is that of the selection, or of the film under the playhead.
     */
    lookForAll(clipId?: ID): void {
      editing((s, p) => {
        const from =
          clipId ??
          lookTargets(p, ui().selection, shared.frame()).clips.find((id) => lookOf(p.clips[id])?.enabled);
        if (from === undefined) {
          toast('Select a clip that has a look to give it to the others.', 'info');
          return;
        }
        const has = p.clips[from] && lookOf(p.clips[from]);
        if (!has?.enabled) return;
        const r = lookForAll(p, from);
        if (r.edits.length) {
          s.store.commit(r.edits);
          // Most of them are not to be seen from here, so what was done can be taken back at once.
          shared.sayWithUndo(lookForAllNotice(String(has.params.look), r));
        } else if (r.locked) toast(shared.locked, 'info');
        else toast('All clips have this look already.', 'info');
      });
    },

    /** Open a tab of the library with all it has, and with `typing` go straight to its search. */
    openLibrary(libraryTab: LibraryTab, typing = false): void {
      // Only the colour workspace has no library.
      const workspace = ui().workspace === 'color' ? 'edit' : ui().workspace;
      ui().set({ workspace, libraryTab, librarySearch: '' });
      shared.showPanel('library');
      if (typing) focusSearch();
    },

    /**
     * Open the inspector at a row that was asked for by its name, and put the keyboard into its
     * number. A clip that was only found, or a linked sound that is needed for it, is selected.
     */
    showRow(row: RowName): void {
      editing((_, p) => {
        const { selection } = ui();
        const r = rowTargets(p, row, selection, shared.frame());
        if (!('select' in r)) {
          toast(r.locked ? shared.locked : ROWS[row].without, 'info');
          return;
        }
        if (r.select.length !== selection.length || ui().selectedTransition) ui().select(r.select);
        ui().set({ workspace: 'edit', revealRow: row });
        shared.showPanel('main');
      });
    },

    /** Take captions out of a subtitle file, chosen here. */
    async importCaptions(): Promise<void> {
      let may = false;
      editing(() => (may = true));
      if (!may) return;
      const s = session();
      const files = await shared.pickFiles('.srt,.vtt', true);
      if (files.length && session() === s) await shared.importFiles(files);
    },
  };
}
