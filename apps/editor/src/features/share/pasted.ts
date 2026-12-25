/** Going where a link leads that somebody pasted into a field of this page. */
import { homeServer } from '../../session/api';
import { readPasted } from '../../session/links';
import { confirm } from '../../ui/confirm';

/**
 * Go to a screen of this page. A link that is in the address bar already is followed once more:
 * whoever pastes it means it to be tried again.
 */
export function goTo(hash: string): void {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

/**
 * Follow a pasted link: here when it belongs to this page, and after a question when it opens
 * elsewhere. `gone` is asked after a wait, whether whoever pasted it has left the field meanwhile;
 * nobody is taken anywhere then. `null`: it is no link of ours, which is to be said at the field.
 */
export async function followPasted(
  link: string,
  gone: () => boolean,
): Promise<'here' | 'elsewhere' | 'stayed' | null> {
  let pasted = readPasted(link);
  const home = homeServer();
  if (pasted && 'elsewhere' in pasted && home) {
    // It may be another name of this editor's own server.
    const health = await home.health();
    if (gone()) return 'stayed';
    pasted = readPasted(link, health?.publicUrl);
  }
  if (!pasted) return null;
  if ('here' in pasted) {
    goTo(pasted.here);
    return 'here';
  }
  const { host, url } = pasted.elsewhere;
  const sure = await confirm({
    title: `This link opens at ${host}. Open it there?`,
    confirmLabel: 'Open',
  });
  if (!sure) return 'stayed';
  location.assign(url);
  return 'elsewhere';
}
