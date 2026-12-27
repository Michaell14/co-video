import { describe, expect, it } from 'vitest';
import { spokenValue, unitInWords } from '../src/ui/spoken';

describe('a value as it is read out', () => {
  it('has the digits of the field beside it, and its unit in words', () => {
    expect(spokenValue(1, { scale: 100, suffix: '%' })).toBe('100 percent');
    expect(spokenValue(0.256, { precision: 2 })).toBe('0.26');
    expect(spokenValue(15, { suffix: 'f' })).toBe('15 frames');
    expect(spokenValue(3, { precision: 1, suffix: ': 1' })).toBe('3.0 to 1');
    expect(spokenValue(12, { suffix: 'nits' })).toBe('12 nits');
  });

  it('says minus with a real sign, and none before a nought', () => {
    expect(spokenValue(-12.5, { precision: 1, suffix: '°' })).toBe('−12.5 degrees');
    expect(spokenValue(-0.001, { precision: 2, suffix: 'dB' })).toBe('0.00 decibels');
  });

  it('knows a unit whatever space stands around it', () => {
    expect(unitInWords(' px')).toBe('pixels');
  });
});
