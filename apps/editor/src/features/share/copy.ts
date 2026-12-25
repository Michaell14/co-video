/** Putting something on the clipboard, and what becomes of it where a page is not let there. */
import { toast } from '../../ui/core';

/** A page has a clipboard only over HTTPS or on localhost, and may be refused it even there. */
export async function toClipboard(text: string): Promise<boolean> {
  const done = await navigator.clipboard?.writeText(text).then(
    () => true,
    () => false,
  );
  return done ?? false;
}

/** Said of a text that is on the screen and was selected because it could not be copied. */
export const SELECTED_INSTEAD =
  'This page cannot reach the clipboard. The text is selected: copy it from where it stands.';

/**
 * Copy `text` and say so. `shown` is the element that has the text on the screen, if there is one:
 * it is left selected where the clipboard is out of reach, so that the usual keys copy it from
 * there. Returns whether it was copied.
 */
export async function copyText(text: string, copied: string, shown?: Element | null): Promise<boolean> {
  const done = await toClipboard(text);
  if (done) toast(copied, 'success');
  else if (shown) {
    getSelection()?.selectAllChildren(shown);
    toast(SELECTED_INSTEAD);
  } else toast('This page cannot reach the clipboard, so nothing was copied.', 'error');
  return done;
}
