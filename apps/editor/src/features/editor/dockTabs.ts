/**
 * The tabs of the right-hand column. Where the window has room for every panel they are what the
 * workspace is for, and the comments. In a smaller one the panels that find no place of their own
 * are tabs as well.
 */
import type { Workspace } from '../../state/ui';
import type { Form } from './arrange';

/**
 * `library`: what stands at the left in a large window. `main`: what the workspace is for. `captions`: the
 * list of all captions, for as long as there are any where one works.
 */
export type DockTab = 'timeline' | 'library' | 'main' | 'captions' | 'comments';

/** Whether there is room for one panel at a time: its tabs then stand under it. */
export const isSmall = (form: Form): boolean => form === 'one' || form === 'beside';

/**
 * Which tabs there are, in their order. `captions` says whether there are captions to list. In a window
 * with room for one panel at a time their list gets no tab: it lies over the inspector while it is open.
 */
export function dockTabs(form: Form, captions = false): readonly DockTab[] {
  if (isSmall(form)) return ['timeline', 'library', 'main', 'comments'];
  const tabs: DockTab[] = captions ? ['main', 'captions', 'comments'] : ['main', 'comments'];
  return form === 'two' ? ['library', ...tabs] : tabs;
}

/**
 * Which of them is open: the one opened last, if this form has it. Without one it is the panel the
 * workspace is for. On a small screen that is the timeline, or the comments for somebody who has
 * nothing to do on a timeline.
 */
export function dockTab(form: Form, dock: DockTab | null, canEdit: boolean, captions = false): DockTab {
  if (dock === 'captions') return captions ? 'captions' : 'main';
  if (dock && dockTabs(form).includes(dock)) return dock;
  if (!isSmall(form)) return 'main';
  return canEdit ? 'timeline' : 'comments';
}

/** What a tab is called in a workspace. The panel in it goes by the same name. */
export function tabName(tab: DockTab, workspace: Workspace): string {
  switch (tab) {
    case 'timeline':
      return 'Timeline';
    case 'library':
      return workspace === 'color' ? 'Scopes' : 'Library';
    case 'captions':
      return 'Captions';
    case 'comments':
      return 'Comments';
    case 'main':
      return workspace === 'color' ? 'Colour' : workspace === 'audio' ? 'Mixer' : 'Inspector';
  }
}

let here: Form = 'three';

/** The form the window has now, for commands: they run outside the page's components. */
export const formHere = (): Form => here;

/** Said by the editor whenever it lays its panels out. */
export function noteForm(form: Form): void {
  here = form;
}
