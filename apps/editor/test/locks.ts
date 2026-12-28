/** The browser's locks, as far as they are used here: shared ones and one that waits for them to go. */
export class FakeLocks {
  private readonly held = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();

  request = async (
    name: string,
    { mode, ifAvailable }: { mode: 'shared' | 'exclusive'; ifAvailable?: boolean },
    fn: (lock: object | null) => unknown,
  ): Promise<unknown> => {
    if (mode === 'exclusive' && this.held.get(name)) {
      if (ifAvailable) return fn(null);
      await new Promise<void>((go) => this.waiting.set(name, [...(this.waiting.get(name) ?? []), go]));
    }
    this.held.set(name, (this.held.get(name) ?? 0) + 1);
    try {
      return await fn({});
    } finally {
      this.held.set(name, this.held.get(name)! - 1);
      if (!this.held.get(name)) for (const go of this.waiting.get(name)?.splice(0) ?? []) go();
    }
  };

  /** Every lock that somebody holds, once for each who does. */
  query = async (): Promise<{ held: { name: string; mode: string }[] }> => ({
    held: Array.from(this.held).flatMap(([name, n]) =>
      Array.from({ length: n }, () => ({ name, mode: 'shared' })),
    ),
  });
}
