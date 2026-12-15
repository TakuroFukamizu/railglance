import { describe, it, expect } from 'vitest';
import { parseAdminBoundaryFile } from '../../src/domain/area/admin-boundary-file';

const square = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0];

function validRaw(): Record<string, any> {
  return {
    schemaVersion: 1,
    source: {
      dataset: 'N03',
      edition: '2026-01-01',
      url: 'https://example.com',
      license: 'CC BY 4.0',
      files: [],
      tool: 'mapshaper 0.8.23',
      simplifyMeters: 20,
    },
    bbox: [138, 34.5, 141.5, 37.75],
    prefectures: [{ code: '01', name: 'A県', bbox: [0, 0, 1, 1], polygons: [[square]] }],
  };
}

describe('parseAdminBoundaryFile', () => {
  it('accepts a valid file', () => {
    const raw = validRaw();
    expect(parseAdminBoundaryFile(raw)).toBe(raw);
  });

  it('rejects schemaVersion 2', () => {
    const raw = validRaw();
    raw.schemaVersion = 2;
    expect(() => parseAdminBoundaryFile(raw)).toThrow();
  });

  it('rejects a bbox of length 3', () => {
    const raw = validRaw();
    raw.bbox = [138, 34.5, 141.5];
    expect(() => parseAdminBoundaryFile(raw)).toThrow();
  });

  it('rejects a prefecture bbox of length 3', () => {
    const raw = validRaw();
    raw.prefectures[0].bbox = [0, 0, 1];
    expect(() => parseAdminBoundaryFile(raw)).toThrow();
  });

  it('rejects an odd-length ring', () => {
    const raw = validRaw();
    raw.prefectures[0].polygons = [[[0, 0, 1, 0, 1, 1, 0, 1, 0]]];
    expect(() => parseAdminBoundaryFile(raw)).toThrow();
  });

  it('rejects a ring with fewer than 4 points', () => {
    const raw = validRaw();
    raw.prefectures[0].polygons = [[[0, 0, 1, 0, 1, 1]]];
    expect(() => parseAdminBoundaryFile(raw)).toThrow();
  });

  it('rejects non-object input', () => {
    expect(() => parseAdminBoundaryFile(null)).toThrow();
    expect(() => parseAdminBoundaryFile('x')).toThrow();
  });
});
