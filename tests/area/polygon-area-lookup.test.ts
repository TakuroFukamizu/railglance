import { describe, it, expect } from 'vitest';
import { PolygonAreaLookup } from '../../src/domain/area/polygon-area-lookup';
import { parseAdminBoundaryFile } from '../../src/domain/area/admin-boundary-file';

// Coordinates are [lon, lat, ...]. Covered bbox: lon 0..10, lat 0..10.
function rect(lon0: number, lat0: number, lon1: number, lat1: number): number[] {
  return [lon0, lat0, lon1, lat0, lon1, lat1, lon0, lat1, lon0, lat0];
}

const file = parseAdminBoundaryFile({
  schemaVersion: 1,
  source: { dataset: 'N03', edition: '2026-01-01', url: '', license: 'CC BY 4.0', files: [], tool: 't', simplifyMeters: 20 },
  bbox: [0, 0, 10, 10],
  prefectures: [
    // A: lon 0..4, lat 0..4 with a hole at lon 1..2, lat 1..2
    { code: '01', name: 'A県', bbox: [0, 0, 4, 4], polygons: [[rect(0, 0, 4, 4), rect(1, 1, 2, 2)]] },
    // B: lon 4..8, lat 0..4 (shares the edge lon=4 with A)
    { code: '02', name: 'B県', bbox: [4, 0, 8, 4], polygons: [[rect(4, 0, 8, 4)]] },
    // C: lon 3..5, lat 6..8 and D overlaps C at lon 4..5
    { code: '03', name: 'C県', bbox: [3, 6, 5, 8], polygons: [[rect(3, 6, 5, 8)]] },
    { code: '04', name: 'D県', bbox: [4, 6, 7, 8], polygons: [[rect(4, 6, 7, 8)]] },
  ],
});

const lookup = new PolygonAreaLookup(file);

describe('PolygonAreaLookup', () => {
  it('returns the prefecture for an inside point', () => {
    expect(lookup.lookup(3, 3)).toEqual({ kind: 'prefecture', code: '01', name: 'A県' });
    expect(lookup.lookup(2, 6)).toEqual({ kind: 'prefecture', code: '02', name: 'B県' });
  });

  it('returns unmatched for a point inside the bbox but in no prefecture', () => {
    expect(lookup.lookup(9, 9)).toEqual({ kind: 'unmatched' });
  });

  it('treats a hole as not belonging to the prefecture', () => {
    expect(lookup.lookup(1.5, 1.5)).toEqual({ kind: 'unmatched' });
  });

  it('returns outside beyond the covered bbox', () => {
    expect(lookup.lookup(-0.1, 5)).toEqual({ kind: 'outside' });
    expect(lookup.lookup(5, 10.1)).toEqual({ kind: 'outside' });
    expect(lookup.lookup(5, -1)).toEqual({ kind: 'outside' });
    expect(lookup.lookup(5, 11)).toEqual({ kind: 'outside' });
  });

  it('treats the exact bbox boundary as inside', () => {
    expect(lookup.lookup(0, 0).kind).not.toBe('outside');
    expect(lookup.lookup(10, 10).kind).not.toBe('outside');
    expect(lookup.lookup(0, 10).kind).not.toBe('outside');
    expect(lookup.lookup(10, 0).kind).not.toBe('outside');
  });

  it('returns unmatched where two prefectures overlap', () => {
    expect(lookup.lookup(7, 4.5)).toEqual({ kind: 'unmatched' });
  });

  it('hitCodes returns both codes where prefectures overlap', () => {
    expect(lookup.hitCodes(7, 4.5).sort()).toEqual(['03', '04']);
    expect(lookup.hitCodes(3, 3)).toEqual(['01']);
    expect(lookup.hitCodes(9, 9)).toEqual([]);
  });

  it('returns unmatched on a shared edge, mid-edge and at a vertex', () => {
    expect(lookup.lookup(2, 4)).toEqual({ kind: 'unmatched' }); // middle of the shared edge lon=4
    expect(lookup.lookup(4, 4)).toEqual({ kind: 'unmatched' }); // shared vertex
    expect(lookup.lookup(0, 4)).toEqual({ kind: 'unmatched' }); // shared vertex
    expect(lookup.lookup(2 + 1e-12, 4)).toEqual({ kind: 'unmatched' }); // within tolerance
    expect(lookup.lookup(2, 4 - 1e-12)).toEqual({ kind: 'unmatched' });
  });

  it('returns the owning prefecture on an edge only that prefecture has', () => {
    expect(lookup.lookup(0, 2)).toEqual({ kind: 'prefecture', code: '01', name: 'A県' }); // outer edge lat=0, mid-edge
    expect(lookup.lookup(2, 0)).toEqual({ kind: 'prefecture', code: '01', name: 'A県' }); // outer edge lon=0, mid-edge
    expect(lookup.lookup(0, 0)).toEqual({ kind: 'prefecture', code: '01', name: 'A県' }); // outer vertex
    expect(lookup.lookup(2, 8)).toEqual({ kind: 'prefecture', code: '02', name: 'B県' }); // B outer edge lon=8
    expect(lookup.lookup(1, 1.5)).toEqual({ kind: 'prefecture', code: '01', name: 'A県' }); // A's own hole edge
  });

  it('returns unmatched on one prefecture\'s edge that lies inside another prefecture', () => {
    // lat 7, lon 4 is on D's edge lon=4 and strictly inside C.
    expect(lookup.lookup(7, 4)).toEqual({ kind: 'unmatched' });
  });

  it('resolves points just off a hole edge', () => {
    expect(lookup.lookup(2, 3.99)).toMatchObject({ kind: 'prefecture', code: '01' });
    expect(lookup.lookup(2, 4.01)).toMatchObject({ kind: 'prefecture', code: '02' });
  });

  it('does not depend on prefecture order', () => {
    const reversed = new PolygonAreaLookup({ ...file, prefectures: [...file.prefectures].reverse() });
    for (const [lat, lon] of [[3, 3], [1.5, 1.5], [7, 4.5], [2, 4], [9, 9], [2, 6]]) {
      expect(reversed.lookup(lat, lon)).toEqual(lookup.lookup(lat, lon));
    }
  });
});
