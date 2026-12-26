/**
 * Keys that are held together: with K down, J and L creep at a quarter of the speed until one of the
 * two is let go of. Tapped, they go on by one frame.
 */
import { cmd } from './commands';
import { eventKeys } from './keys';

const held = new Set<string>();

/** The key itself, whatever Shift or Ctrl came to be held with it. */
const plain = (e: KeyboardEvent): string => eventKeys(e).split('+').pop() ?? '';

/** Take note of a key that goes down. True when it creeps, and is not to do what it does by itself. */
export function holdKey(e: KeyboardEvent, keys: string): boolean {
  if (keys === 'k') held.add('k');
  if ((keys !== 'j' && keys !== 'l') || !held.has('k')) return false;
  e.preventDefault();
  if (!e.repeat) {
    held.add(keys);
    cmd.creep(keys === 'l' ? 1 : -1);
  }
  return true;
}

const creeping = (): boolean => held.has('j') || held.has('l');

/** Let go of J, or of L or K that is held with it, and it stops. Any other key coming up does nothing. */
export function handleKeyUp(e: KeyboardEvent): void {
  // While it is held, macOS says of no other key that it is let go of.
  if (e.key === 'Meta') return releaseKeys();
  const crept = creeping();
  if (held.delete(plain(e)) && crept) stop();
}

/** The window is left, and will not be told when a key is let go of. */
export function releaseKeys(): void {
  const crept = creeping();
  held.clear();
  if (crept) stop();
}

function stop(): void {
  held.delete('j');
  held.delete('l');
  cmd.creep(0);
}
