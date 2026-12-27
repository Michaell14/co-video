/** Commands for the panels themselves: which of them is open, and how large they are. */
import { dockTab, dockTabs, formHere, isSmall, type DockTab } from '../features/editor/dockTabs';
import { focusPart, keepPart } from '../features/editor/parts';
import { toast } from '../ui/core';
import { spendKeys, usingKeyboard } from '../ui/layers';
import type { Session } from '../session/session';
import { clipsAtFrame } from './edits';
import { useUI, type Workspace } from './ui';

const ui = () => useUI.getState();

/** Give the keyboard to what `selector` finds, which is drawn a moment later. */
function focusSoon(selector: string, tries = 12): void {
  requestAnimationFrame(() => {
    const found = document.querySelector<HTMLElement>(selector);
    if (found) found.focus();
    else if (tries > 0) focusSoon(selector, tries - 1);
  });
}

export function panelCommands(session: () => Session | null, frame: () => number) {
  /** The tab that was open before the comments. */
  let before: DockTab | null = null;

  const openNow = (): DockTab | null => {
    const form = formHere();
    if (ui().dockFolded && form === 'one') return null;
    return dockTab(form, ui().dock, session()?.canEdit ?? true);
  };

  const showPanel = (tab: DockTab): void => {
    // A panel with a place of its own in this window is there already.
    if (!dockTabs(formHere()).includes(tab)) return;
    const now = openNow();
    if (tab === 'comments' && now !== 'comments') before = now;
    ui().set({ dock: tab, dockFolded: false });
  };

  /** What somebody who comes to the timeline by the keyboard is after: what is selected, else what is seen. */
  const clipsHere = (): string[] => {
    const s = session();
    if (!s) return [];
    return [...ui().selection, ...clipsAtFrame(s.store.get(), frame()).map((c) => c.id)];
  };

  return {
    /** Take the keyboard to the next part of the window, or to the one before. */
    focusPanel: (step: 1 | -1): void => focusPart(step, clipsHere()),

    /** The panels stand elsewhere now: the keyboard is not left behind where they were. */
    keepKeyboard: (): void => keepPart(clipsHere()),

    /** Open a tab of the right-hand column: what was asked for is in it. */
    showPanel,

    /** On a small screen: put the panel away under its tabs, and give its room to the picture. */
    foldPanel(): void {
      ui().set({ dockFolded: true });
    },

    /** To the comments, with the keyboard where one is written, and back to the tab that was open before. */
    toggleComments(): void {
      if (openNow() === 'comments') {
        // What the keyboard was on goes with the comments. It goes on from the tab that comes.
        const inside = usingKeyboard() && !!document.activeElement?.closest('.dock__body');
        showPanel(before ?? (isSmall(formHere()) ? 'timeline' : 'main'));
        if (inside) focusSoon('.dock [role="tab"][aria-selected="true"]');
        return;
      }
      showPanel('comments');
      // The key that opened them has done its work: held, it writes nothing.
      spendKeys();
      // Somebody who may only watch has nothing to write in, and is taken to the tab.
      focusSoon(session()?.canComment ? '.composer textarea' : '.dock [role="tab"][aria-selected="true"]');
    },

    /**
     * Go to a workspace. Comments stay open through that: whoever works through notes looks at a
     * shot here and at its colour there. Asked for the workspace that is open already, it is the
     * panel the workspace is for that is wanted.
     */
    openWorkspace(workspace: Workspace): void {
      if (ui().workspace === workspace) showPanel('main');
      else ui().set({ workspace });
    },

    /** Forget every size that was set by hand. */
    resetPanels(): void {
      ui().set({ panels: {}, headerWidth: null });
      toast('The panels are back to the sizes that suit this window.');
    },
  };
}
