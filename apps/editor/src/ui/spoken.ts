/** Numbers in the words a screen reader says, from the same digits that stand in the field beside them. */

const UNITS: Record<string, string> = {
  '%': 'percent',
  px: 'pixels',
  '°': 'degrees',
  f: 'frames',
  s: 'seconds',
  dB: 'decibels',
  Mbps: 'megabits per second',
  ': 1': 'to 1',
};

/** The unit of a field in words. One that is a word already (nits, stops) stays as it is. */
export const unitInWords = (suffix: string): string => UNITS[suffix.trim()] ?? suffix.trim();

export interface NumberLook {
  /** What the number is multiplied by for display (100 for percent). */
  scale?: number;
  precision?: number;
  suffix?: string;
}

/**
 * A value as it is read out: `100 percent`, `−12.5 degrees`, `15 frames`. With a real minus sign, which is
 * said, where a hyphen before a digit is passed over by some.
 */
export function spokenValue(value: number, { scale = 1, precision = 0, suffix }: NumberLook = {}): string {
  const digits = Math.abs(value * scale).toFixed(precision);
  const minus = value * scale < 0 && Number(digits) !== 0 ? '−' : '';
  return [minus + digits, suffix && unitInWords(suffix)].filter(Boolean).join(' ');
}
