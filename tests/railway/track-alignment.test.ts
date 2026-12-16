import { describe, it, expect } from 'vitest';
import {
  findSectionAt,
  validateCurveSections,
  validateGradientSections,
} from '../../src/domain/railway/track-alignment';

const curve = (id: string, start: number, end: number, overrides: Record<string, unknown> = {}) => ({
  id,
  startOffsetMeters: start,
  endOffsetMeters: end,
  minRadiusMeters: 400,
  valueKind: 'curated',
  confidence: 0.9,
  ...overrides,
});

const gradient = (id: string, start: number, end: number, overrides: Record<string, unknown> = {}) => ({
  id,
  startOffsetMeters: start,
  endOffsetMeters: end,
  gradientPermilleForward: 25,
  valueKind: 'curated',
  confidence: 0.9,
  ...overrides,
});

describe('track alignment sections', () => {
  it('accepts valid sections and sorts them by start offset', () => {
    const result = validateCurveSections([curve('b', 500, 900), curve('a', 0, 400)], 1000);
    expect(result?.map((section) => section.id)).toEqual(['a', 'b']);

    const gradients = validateGradientSections([gradient('g2', 600, 1000), gradient('g1', 0, 600)], 1000);
    expect(gradients?.map((section) => section.startOffsetMeters)).toEqual([0, 600]);
  });

  it('rejects non-finite, out-of-range, and overlapping sections', () => {
    expect(validateCurveSections([curve('a', Number.NaN, 400)], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 1001)], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', -1, 400)], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 400, 400)], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 400, { minRadiusMeters: 0 })], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 400, { confidence: 1.2 })], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 400, { valueKind: 'guess' })], 1000)).toBeNull();
    expect(validateCurveSections([curve('', 0, 400)], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 600), curve('b', 500, 900)], 1000)).toBeNull();
    expect(validateCurveSections('not-an-array', 1000)).toBeNull();
    expect(validateGradientSections([gradient('g', 0, 400, { gradientPermilleForward: 120 })], 1000)).toBeNull();
    expect(validateGradientSections([gradient('g', 0, 400, { gradientPermilleForward: Infinity })], 1000)).toBeNull();
  });

  it('rejects a repeated id within one array', () => {
    // The display hold identifies a section by line and id; two places sharing one id would
    // let the second skip the enter conditions.
    expect(validateCurveSections([curve('a', 0, 100), curve('a', 500, 600)], 1000)).toBeNull();
    expect(validateGradientSections([gradient('g', 0, 100), gradient('g', 500, 600)], 1000)).toBeNull();
  });

  it('rejects an implausibly small radius such as a km value entered as metres', () => {
    expect(validateCurveSections([curve('a', 0, 100, { minRadiusMeters: 0.4 })], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 100, { minRadiusMeters: 4 })], 1000)).toBeNull();
    expect(validateCurveSections([curve('a', 0, 100, { minRadiusMeters: 28 })], 1000)).not.toBeNull();
  });

  it('findSectionAt treats endOffsetMeters as exclusive', () => {
    const sections = [curve('a', 100, 300)] as Array<{ id: string; startOffsetMeters: number; endOffsetMeters: number }>;
    expect(findSectionAt(sections, 99)).toBeNull();
    expect(findSectionAt(sections, 100)?.id).toBe('a');
    expect(findSectionAt(sections, 299.9)?.id).toBe('a');
    expect(findSectionAt(sections, 300)).toBeNull();
    expect(findSectionAt(undefined, 150)).toBeNull();
  });
});
