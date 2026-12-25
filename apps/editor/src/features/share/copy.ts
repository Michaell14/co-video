/** Putting something on the clipboard, and what becomes of it where a page is not let there. */
import { toast } from '../../ui/core';

/**
 * Copy `text` and say so. A page has a clipboard only over HTTPS or on localhost, and may be
 * refused it even there. `shown` is the element that has the text on the screen, if there is one:
 * it is left selected then, so that the usual keys copy it from there. Returns whether it was copied.
 */
export async function copyText(text: string, copied: string, shown?: Element | null): Promise<boolean> {
  const done =
    (await navigator.clipboard?.writeText(text).then(
      () => true,
      () => false,
    )) ?? false;
  if (done) toast(copied, 'success');
  else if (shown) {
    getSelection()?.selectAllChildren(shown);
    toast('This page cannot reach the clipboard. The text is selected: copy it from where it stands.');
  } else toast('This page cannot reach the clipboard, so nothing was copied.', 'error');
  return done;
}
