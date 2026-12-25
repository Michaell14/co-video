/** What kind of device and browser this page is open in, for the screens that depend on it. */

/**
 * A phone: a finger for a pointer, and a screen that no editor fits on. A tablet is not one, nor is
 * a small window on a computer.
 */
export const isPhone = (): boolean =>
  matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
