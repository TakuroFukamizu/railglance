import { describe, it, expect } from 'vitest';
import { formatAreaText } from '../../src/domain/area/format-area-text';

describe('formatAreaText', () => {
  it('returns empty string when area is undefined', () => {
    expect(formatAreaText(undefined)).toBe('');
  });

  it('returns empty string when prefectureName is null', () => {
    expect(formatAreaText({ prefectureName: null, isCrossing: false })).toBe('');
    expect(formatAreaText({ prefectureName: null, isCrossing: true })).toBe('');
  });

  it('returns the prefecture name normally', () => {
    expect(formatAreaText({ prefectureName: '東京都', isCrossing: false })).toBe('東京都');
  });

  it('prefixes an arrow while crossing', () => {
    expect(formatAreaText({ prefectureName: '埼玉県', isCrossing: true })).toBe('→埼玉県');
  });
});
