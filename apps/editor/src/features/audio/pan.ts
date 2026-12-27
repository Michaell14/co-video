/** Where a sound stands between left and right, from -1 to 1: as a mixer writes it, and in words. */

const share = (pan: number): number => Math.round(Math.abs(pan) * 100);

/** `C`, `L30`, `R100`: there is room for four characters beside the slider. */
export const panMark = (pan: number): string =>
  share(pan) === 0 ? 'C' : `${pan < 0 ? 'L' : 'R'}${share(pan)}`;

/** `Centre`, `30 left`, `100 right`: what is read out, where a `C` or a minus sign would say nothing. */
export const panPlace = (pan: number): string =>
  share(pan) === 0 ? 'Centre' : `${share(pan)} ${pan < 0 ? 'left' : 'right'}`;
