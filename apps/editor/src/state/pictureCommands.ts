/**
 * The commands about the shape of the picture and what lies over it: the frame of the project, how
 * clips fit into it, titles that suit it. They are part of `cmd`, which spreads them in, and take from
 * there what they share with the others: this file imports nothing of `commands.ts`.
 */
import { DEFAULT_TEXT, isCompound, type Clip, type Edit, type ID, type Project } from '@tandem/core';
import { titleFonts } from '@tandem/engine';
import { titleFor, type TextPreset } from '../features/library/titles';
import type { Session } from '../session/session';
import { toast, type ToastAction } from '../ui/core';
import { unlocked } from './edits';
import { isFilm } from './looks';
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
import { useUI } from './ui';

/** What the commands here have of those they stand among. */
export interface Shared {
  /** Run `fn` when the project may be edited, and say why not when it may not. */
  editing(fn: (s: Session, p: Project) => void): void;
  session(): Session | null;
  /** The frame of the open timeline the playhead is on. */
  frame(): number;
  /** Make room for the side panel a command is about to use. */
  uncover(side: 'left' | 'right'): void;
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
          next: () => (now === null ? null : { text: now, action: choice(fit) }),
        };
      });
      return { ...first, or: second, watch: whileFrame(s) };
    };
    const text = news && shapeNotice(news);
    toast(
      text ?? `The project is now ${width} × ${height}.`,
      'info',
      news?.bars.length ? choice(null) : undefined,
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
     * shape than it, offer to give it theirs. `before` is the project as it was.
     */
    offerShapeOf(before: Project, created: readonly ID[]): void {
      const s = session();
      const offer = s && offerShape(before, s.store.get(), created);
      if (!s || !offer) return;
      toast(offer.text, 'info', {
        label: offer.button,
        run: () => {
          if (session() === s && s.canEdit) void change(s, offer.to);
        },
        watch: whileFrame(s),
      });
    },

    /** Another way to fit, for the selected videos and pictures. A compound clip has the size of the frame. */
    fitSelected(fit: 'contain' | Filling): void {
      editing((s, p) => {
        const chosen = ui()
          .selection.map((id) => p.clips[id])
          .filter((c) => c && isFilm(c) && !isCompound(c));
        const ids = unlocked(
          p,
          chosen.map((c) => c.id),
        );
        if (!ids.length) {
          toast(chosen.length ? shared.locked : 'Select the clips first.', 'info');
          return;
        }
        const edits = ids
          .filter((id) => p.clips[id].fit !== fit)
          .map((id): Edit => ({ op: 'updateClip', id, patch: { fit } }));
        if (edits.length) s.store.commit(edits);
        toast(filledNotice(fit, ids.length, chosen.length - ids.length));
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
