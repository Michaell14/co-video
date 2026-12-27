/**
 * What is said of imported files that this device did not take, or that were not what they had been by
 * the time they were copied to it. Files come in by the dozen, and all of them can have the same the
 * matter with them: that is one notice, however many there are, and one more at the end for those that
 * came after it.
 */
import type { Asset, ID } from '@tandem/core';
import type { SaveResult } from './mediaStore';

type Trouble = Exclude<SaveResult, 'saved'>;

/** How long more files are waited for before something is said of the ones there are. */
const GATHER_MS = 400;

interface Host {
  /** Whether files of the project are still being read, or copied to the device. */
  busy: () => boolean;
  /** Whether that is still so of a file, and matters to anybody. */
  holds: (id: ID, trouble: Trouble) => boolean;
  say: (text: string, files: readonly Pick<Asset, 'id' | 'name'>[], trouble: Trouble) => void;
  /** Whether others wait for the files of this project. */
  shared: () => boolean;
}

/** What there is to say of `files` that all ended the same way, in a project that is `shared` or not. */
export function unstoredNotice(
  files: readonly Pick<Asset, 'name'>[],
  trouble: Trouble,
  shared = false,
): string {
  const one = files.length === 1;
  const names = `“${files[0].name}”${one ? '' : ` and ${files.length - 1} more file${files.length > 2 ? 's' : ''}`}`;
  const [it, its, were] = one ? ['it', 'its', 'was'] : ['they', 'their', 'were'];
  const them = one ? 'it' : 'them';
  const menu = one ? 'its menu' : 'the menu of each';
  if (trouble === 'changed')
    return `${names} ${were} changed while ${it} ${were} being imported, so ${its} ${one ? 'copy' : 'copies'} may be damaged. Choose “Replace media…” from ${menu} in the media pool.`;
  if (trouble === 'unreadable')
    return `${names} ${were} changed or moved while ${it} ${were} being imported, so there is no copy of ${them}. Choose “Relink media…” from ${menu} in the media pool.`;
  if (trouble === 'part')
    return (
      `Part of ${names} can’t be read from this computer’s disk, so ` +
      (shared
        ? `the others can’t get ${them}.`
        : `${it} can’t be kept: ${it} ${one ? 'is' : 'are'} gone when you leave.`) +
      ` Import another copy of ${them}.`
    );
  return (
    (trouble === 'no-space'
      ? `There is no room on this device to keep ${names}.`
      : `${names} could not be saved on this device.`) +
    ` Keep this page open: ${it} ${one ? 'stays' : 'stay'} usable here, and saving ${them} is tried again.`
  );
}

export class Unstored {
  private readonly files = new Map<Trouble, Pick<Asset, 'id' | 'name'>[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Something was said since files began to come in, and the rest is said once none does any more. */
  private said = false;

  constructor(private readonly host: Host) {}

  add(asset: Pick<Asset, 'id' | 'name'>, trouble: Trouble): void {
    this.files.set(trouble, [...(this.files.get(trouble) ?? []), asset]);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(this.look, GATHER_MS);
  }

  private readonly look = (): void => {
    this.timer = null;
    const busy = this.host.busy();
    if (busy && this.said) {
      this.timer = setTimeout(this.look, GATHER_MS);
      return;
    }
    let said = false;
    for (const [trouble, files] of this.files) {
      const left = files.filter(({ id }) => this.host.holds(id, trouble));
      if (!left.length) continue;
      this.host.say(unstoredNotice(left, trouble, this.host.shared()), left, trouble);
      said = true;
    }
    this.files.clear();
    this.said = busy && said;
  };
}
