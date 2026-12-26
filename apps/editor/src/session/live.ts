/**
 * One value that says when it changes. For what changes far more often than the rest of what a
 * session says of itself: whoever only shows the role of a person is not drawn again for it.
 */
export class Live<T> {
  private readonly listeners = new Set<() => void>();

  constructor(private value: T) {}

  get = (): T => this.value;

  set(value: T): void {
    if (Object.is(value, this.value)) return;
    this.value = value;
    for (const fn of Array.from(this.listeners)) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
}
