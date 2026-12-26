/**
 * Projects that were deleted from this device while a tab still had them open. Such a tab holds
 * the project in memory, reads its media from the device and may yet be told to keep all of it. So
 * the files go once it has been closed, by whichever tab is there to do it. The note that stays here
 * until then is how the next start knows, when that tab was the last one.
 */
const KEY = 'tandem.deleted.v1';

/** Read at every call: another tab may have written it a moment ago. */
function read(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function write(ids: Set<string>): void {
  try {
    if (ids.size) localStorage.setItem(KEY, JSON.stringify(Array.from(ids)));
    else localStorage.removeItem(KEY);
  } catch {
    // Without a note, the tab that deletes the project does it as long as it is there.
  }
}

export const deletions = {
  list: (): string[] => Array.from(read()),
  has: (id: string): boolean => read().has(id),
  note(id: string): void {
    write(read().add(id));
  },
  /** Its files are gone, or somebody chose to keep the project after all. */
  forget(id: string): void {
    const ids = read();
    if (ids.delete(id)) write(ids);
  },
};
